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
import { Campanhas } from '../campanhas';
import { Torre } from '../torre';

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

export function criarServidorMcp(catalogo: Catalogo, consultas: Consultas, campanhas: Campanhas, torre: Torre): McpServer {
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

  // ---------- Campanhas cadastradas pelo negócio (leitura) ----------
  const CAMPANHA_ID = z.string().uuid().describe('Identificador da campanha (veja listar_campanhas).');

  servidor.registerTool(
    'listar_campanhas',
    {
      description: 'Lista as campanhas cadastradas pelo negócio numa jornada: nome, canal, período, status (planejada, ativa, terminada ou encerrada) e se já tem snapshot congelado.',
      inputSchema: { jornada: JORNADA },
      annotations: SO_LEITURA,
    },
    async ({ jornada }) =>
      protegido(async () => {
        catalogo.jornada(jornada);
        const lista = campanhas.listar(jornada).map((c) => ({
          id: c.id, nome: c.nome, etiqueta: c.etiqueta, canal: c.canal, inicio: c.inicio, fim: c.fim, status: c.status, tem_snapshot: c.tem_snapshot,
        }));
        return ok({ tipo: 'campanhas', campanhas: lista });
      }),
  );

  servidor.registerTool(
    'consultar_campanha',
    {
      description:
        'Resultado de uma campanha no período dela: sessões, conversão, crashes por mil sessões, funil por etapa (desistência e tempo de abertura), mix de versão, sistema e dia da semana, e a causa técnica provável. Campanhas encerradas devolvem o snapshot congelado.',
      inputSchema: { campanha_id: CAMPANHA_ID },
      annotations: SO_LEITURA,
    },
    async ({ campanha_id }) =>
      protegido(async () => {
        const { campanha, visao, congelada } = await campanhas.visao(campanha_id);
        return ok({
          tipo: 'funil',
          campanha: campanha.nome,
          congelada,
          janela: visao.janela,
          sessoes: visao.sessoes,
          conversao: visao.conversao,
          crashes_por_mil_sessoes: visao.crashes_por_mil_sessoes,
          mix_versao: visao.mix_versao,
          mix_sistema: visao.mix_sistema,
          mix_dia_semana: visao.mix_dia_semana,
          causa_provavel: visao.causa_provavel?.texto ?? null,
          limite_abertura_segundos: visao.limite_abertura_segundos,
          etapas: visao.funil.map((e) => ({
            nome: e.nome, clientes: e.clientes, desistiram_esperando: e.desistiram, desistencia_por_100: e.desistencia_por_100, abertura_p95_segundos: e.abertura_p95,
          })),
        });
      }),
  );

  servidor.registerTool(
    'comparar_campanhas',
    {
      description:
        'Compara de 2 a 6 campanhas da mesma jornada, normalizado por volume (conversão, desistência por 100 clientes, crashes por mil sessões, tempo de abertura), com mix de versão, sistema e dia da semana e o diagnóstico da causa técnica provável de cada uma.',
      inputSchema: { campanha_ids: z.array(CAMPANHA_ID).min(2).max(6) },
      annotations: SO_LEITURA,
    },
    async ({ campanha_ids }) =>
      protegido(async () => {
        const r = await campanhas.comparar(campanha_ids);
        // Etapa mais crítica entre as campanhas: a de maior tempo de abertura em alguma delas.
        const etapas = r.campanhas[0]?.funil.map((e) => e.id) ?? [];
        const critica = etapas
          .map((id) => ({ id, max: Math.max(...r.campanhas.map((c) => c.funil.find((e) => e.id === id)?.abertura_p95 ?? 0)) }))
          .sort((a, b) => b.max - a.max)[0];
        const nomeCritica = r.campanhas[0]?.funil.find((e) => e.id === critica?.id)?.nome ?? '';
        const linha = (rotulo: string, valor: number | null, formato: string) => ({
          valor_filtro: rotulo, valor, valor_formatado: valor == null ? '—' : formatar(valor, formato),
        });
        return ok({
          tipo: 'comparacao_campanhas',
          nota: r.nota,
          campanhas: r.campanhas.map((c) => ({
            nome: c.nome, canal: c.canal, status: c.status, sessoes: c.sessoes, conversao: c.conversao, diferenca_conversao_pp: c.diferenca_conversao_pp,
            crashes_por_mil_sessoes: c.crashes_por_mil_sessoes, mix_versao: c.mix_versao, mix_sistema: c.mix_sistema, mix_dia_semana: c.mix_dia_semana,
            causa_tecnica: c.causa_tecnica, diagnostico: c.diagnostico,
          })),
          comparacoes: [
            { nome: 'Conversão da jornada', comparado_por: 'Campanha', formato: 'percentual', bom_quando: 'maior',
              linhas: r.campanhas.map((c) => linha(c.nome, c.conversao, 'percentual')) },
            ...(critica && critica.max > r.limite_abertura_segundos
              ? [{ nome: `Tempo para a ${nomeCritica.toLowerCase()} abrir (95%)`, comparado_por: 'Campanha', formato: 'segundos', bom_quando: 'menor',
                  linhas: r.campanhas.map((c) => linha(c.nome, c.funil.find((e) => e.id === critica.id)?.abertura_p95 ?? null, 'segundos')) }]
              : []),
          ],
        });
      }),
  );

  // ---------- Torre de Controle: veredito, impacto, rastreamento e canais (somente leitura) ----------
  servidor.registerTool(
    'diagnosticar_jornada',
    {
      description:
        'Responde "a queda foi técnica, de dado ou de negócio, e quanto custou?" para a jornada da campanha: veredito com confiança e evidências, ' +
        'funil com o normal de cada etapa e impacto estimado (desistências a mais, compras e receita perdidas, mídia sem retorno) com as premissas.',
      inputSchema: { periodo: PERIODO, filtros: FILTROS },
      annotations: SO_LEITURA,
    },
    async ({ periodo, filtros }) =>
      protegido(async () => {
        const j = torre.jornada();
        const p = catalogo.periodo(periodo);
        const f = await catalogo.lerFiltros(j, filtros ?? {});
        const a = await torre.analisar(f, p.segundos);
        return ok({
          tipo: 'diagnostico', periodo, filtros: f, veredito: a.veredito, impacto: a.impacto, conversao: a.conversao, conversao_normal: a.conversao_normal,
          etapas: a.etapas.map((e) => ({ nome: e.nome, clientes: e.clientes, desistiram_esperando: e.desistiram, desistencia_por_100: e.desistencia_por_100,
            avancaram: e.avancaram, avancaram_normal: e.avancaram_normal, abertura_p95_segundos: e.abertura_p95, abertura_p95_normal: e.abertura_p95_normal })),
        });
      }),
  );

  servidor.registerTool(
    'saude_rastreamento_e_canais',
    {
      description:
        'Mostra se os eventos das campanhas (origem do clique, instalação, desinstalação, compra) estão chegando no volume esperado e se e-mail, push e SMS estão sendo entregues. ' +
        'Use antes de confiar num relatório de campanha.',
      inputSchema: { periodo: PERIODO },
      annotations: SO_LEITURA,
    },
    async ({ periodo }) =>
      protegido(async () => {
        const p = catalogo.periodo(periodo);
        const nomes = campanhas.nomes();
        const [r, c, avisos] = await Promise.all([torre.rastreamento(p.segundos), torre.canais(p.segundos), torre.avisosDados(null, p.segundos)]);
        return ok({
          tipo: 'rastreamento', periodo, limite_rastreamento: r.limite_atencao, eventos: r.por_evento,
          avisos: avisos.map((x) => ({ campanha: nomes[x.campanha] ?? x.campanha, evento: x.evento_nome, fracao_recebida: x.fracao, texto: x.texto })),
          canais: c.canais, limite_canais: c.limite_atencao,
        });
      }),
  );

  return servidor;
}
