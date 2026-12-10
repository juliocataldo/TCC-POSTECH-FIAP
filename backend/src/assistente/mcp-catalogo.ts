// Servidor MCP somente leitura sobre o catálogo de jornadas.
//
// É a única porta do modelo de IA para os dados: o modelo escolhe uma ferramenta e parâmetros
// (jornada, indicador, período e filtros) e o backend valida tudo contra o catálogo antes de gerar
// a consulta. O modelo nunca escreve PromQL, LogQL ou TraceQL, e nenhuma ferramenta devolve texto
// bruto de log ou trace: só números agregados e textos escritos no próprio catálogo.
import { HttpException } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Catalogo, PERIODOS } from '../catalogo';
import { arred, Consultas, formatar } from '../consultas';

const PERIODO = z
  .enum(Object.keys(PERIODOS) as [string, ...string[]])
  .describe('Janela de tempo: 15m, 1h, 6h, 24h ou 7d.');
const JORNADA = z.string().regex(/^[a-z0-9-]{3,60}$/).describe('Identificador da jornada (veja listar_jornadas).');
const FILTROS = z
  .record(z.string().regex(/^[a-z_]{2,30}$/), z.string().regex(/^[A-Za-z0-9_.\-]{1,64}$/))
  .optional()
  .describe('Filtros opcionais, por exemplo {"campanha":"campanha_verao","os":"android"}. Chaves e valores aceitos: valores_de_filtro.');

const SO_LEITURA = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const MAX_VALORES_COMPARACAO = 12;

type Resultado = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

function ok(dados: Record<string, unknown>): Resultado {
  return { content: [{ type: 'text', text: JSON.stringify(dados) }], structuredContent: dados };
}

// Erros de validação viram mensagens curtas e conhecidas; o resto vira um erro genérico.
async function protegido(fn: () => Promise<Resultado>): Promise<Resultado> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof HttpException ? String((e.getResponse() as any)?.message ?? e.message) : 'Falha ao consultar os dados.';
    return { content: [{ type: 'text', text: JSON.stringify({ erro: msg.slice(0, 200) }) }], isError: true };
  }
}

export function criarServidorMcp(catalogo: Catalogo, consultas: Consultas): McpServer {
  const servidor = new McpServer({ name: 'catalogo-jornadas', version: '1.0.0' }, { capabilities: { tools: {} } });

  servidor.registerTool(
    'listar_jornadas',
    { description: 'Lista as jornadas de negócio do catálogo (id, nome e descrição).', inputSchema: {}, annotations: SO_LEITURA },
    async () => protegido(async () => ok({ jornadas: catalogo.listar().map((j) => ({ id: j.id, nome: j.nome, descricao: j.descricao })) })),
  );

  servidor.registerTool(
    'listar_indicadores',
    {
      description:
        'Lista os indicadores de uma jornada: id, nome, a pergunta de negócio que cada um responde, formato e se é bom quando sobe ou desce. Também lista etapas e filtros da jornada.',
      inputSchema: { jornada: JORNADA },
      annotations: SO_LEITURA,
    },
    async ({ jornada }) =>
      protegido(async () => {
        const j = catalogo.jornada(jornada);
        return ok({
          jornada: j.id,
          etapas: j.etapas.map((e) => e.nome),
          filtros: j.filtros,
          indicadores: catalogo.indicadores(j).map((i) => ({ id: i.id, nome: i.nome, pergunta: i.pergunta, formato: i.formato, bom_quando: i.bom_quando })),
        });
      }),
  );

  servidor.registerTool(
    'valores_de_filtro',
    {
      description: 'Lista os valores existentes de um filtro da jornada (por exemplo, as campanhas, os sistemas ou as versões do app com dados).',
      inputSchema: { jornada: JORNADA, filtro: z.string().regex(/^[a-z_]{2,30}$/) },
      annotations: SO_LEITURA,
    },
    async ({ jornada, filtro }) =>
      protegido(async () => {
        const j = catalogo.jornada(jornada);
        const f = j.filtros.find((x) => x.id === filtro);
        if (!f) return ok({ erro: `Filtro desconhecido. Use um destes: ${j.filtros.map((x) => x.id).join(', ')}.` });
        return ok({ filtro: f.id, nome: f.nome, valores: await catalogo.valoresFiltro(j, f.id) });
      }),
  );

  servidor.registerTool(
    'consultar_indicador',
    {
      description: 'Devolve o valor agregado de um indicador no período e a série no tempo, com filtros opcionais. Use para perguntas de "quanto", "quantos" e "como está".',
      inputSchema: { jornada: JORNADA, indicador: z.string().regex(/^[a-z][a-z0-9_]{2,39}$/), periodo: PERIODO, filtros: FILTROS },
      annotations: SO_LEITURA,
    },
    async ({ jornada, indicador, periodo, filtros }) =>
      protegido(async () => {
        const j = catalogo.jornada(jornada);
        const f = await catalogo.lerFiltros(j, filtros ?? {});
        const r = await consultas.indicador(j, indicador, periodo, f);
        return ok({
          tipo: 'indicador',
          indicador: r.id,
          nome: r.nome,
          formato: r.formato,
          bom_quando: r.bom_quando,
          periodo,
          filtros: f,
          valor: r.valor == null ? null : arred(r.valor, 4),
          valor_formatado: r.valor == null ? 'sem dados' : formatar(r.valor, r.formato),
          serie: r.serie.map(([t, v]) => [t, v == null ? null : arred(v, 4)]),
        });
      }),
  );

  servidor.registerTool(
    'comparar_indicador',
    {
      description:
        'Compara um indicador entre os valores de um filtro (por exemplo, por versão do app, por sistema ou por campanha). Use para perguntas de "qual versão", "Android ou iOS", "qual campanha".',
      inputSchema: {
        jornada: JORNADA,
        indicador: z.string().regex(/^[a-z][a-z0-9_]{2,39}$/),
        periodo: PERIODO,
        comparar_por: z.string().regex(/^[a-z_]{2,30}$/).describe('Id do filtro usado na comparação, por exemplo "versao_app".'),
        filtros: FILTROS,
      },
      annotations: SO_LEITURA,
    },
    async ({ jornada, indicador, periodo, comparar_por, filtros }) =>
      protegido(async () => {
        const j = catalogo.jornada(jornada);
        const dim = j.filtros.find((x) => x.id === comparar_por);
        if (!dim) return ok({ erro: `Não dá para comparar por esse filtro. Use um destes: ${j.filtros.map((x) => x.id).join(', ')}.` });
        const base = await catalogo.lerFiltros(j, filtros ?? {});
        const valores = (await catalogo.valoresFiltro(j, dim.id)).slice(0, MAX_VALORES_COMPARACAO);
        const linhas = [];
        for (const v of valores) {
          const r = await consultas.indicador(j, indicador, periodo, { ...base, [dim.id]: v });
          linhas.push({ valor_filtro: v, valor: r.valor == null ? null : arred(r.valor, 4), valor_formatado: r.valor == null ? 'sem dados' : formatar(r.valor, r.formato) });
        }
        const i = catalogo.indicador(j, indicador);
        return ok({ tipo: 'comparacao', indicador: i.id, nome: i.nome, formato: i.formato, bom_quando: i.bom_quando, periodo, comparado_por: dim.nome, filtros: base, linhas });
      }),
  );

  servidor.registerTool(
    'consultar_funil',
    {
      description: 'Devolve o funil da jornada por etapa: quantos clientes viram cada tela, quantos desistiram esperando ela carregar e o tempo de abertura para 95% dos clientes.',
      inputSchema: { jornada: JORNADA, periodo: PERIODO, filtros: FILTROS },
      annotations: SO_LEITURA,
    },
    async ({ jornada, periodo, filtros }) =>
      protegido(async () => {
        const j = catalogo.jornada(jornada);
        const f = await catalogo.lerFiltros(j, filtros ?? {});
        return ok({ tipo: 'funil', periodo, filtros: f, ...(await consultas.funil(j, periodo, f)) });
      }),
  );

  servidor.registerTool(
    'alertas_ativos',
    {
      description: 'Lista os alertas de negócio disparados nos últimos 5 minutos e as campanhas no ar. As mensagens vêm do catálogo.',
      inputSchema: { jornada: JORNADA, filtros: FILTROS },
      annotations: SO_LEITURA,
    },
    async ({ jornada, filtros }) =>
      protegido(async () => {
        const j = catalogo.jornada(jornada);
        const f = await catalogo.lerFiltros(j, filtros ?? {});
        return ok({ tipo: 'alertas', ...(await consultas.alertas(j, f)) });
      }),
  );

  return servidor;
}
