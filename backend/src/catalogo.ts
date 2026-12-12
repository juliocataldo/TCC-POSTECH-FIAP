// Catálogo de jornadas: base em YAML (somente leitura) + indicadores cadastrados
// pelo time técnico (arquivo JSON no volume de dados).
import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { readFileSync, existsSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { config } from './config';
import { ConsultaInvalida, Fontes } from './fontes';

export type Formato = 'numero' | 'percentual' | 'segundos';

export interface Indicador {
  id: string;
  nome: string;
  pergunta: string;
  formato: Formato;
  bom_quando: 'maior' | 'menor';
  padrao?: boolean;
  consulta: string;
  // Indicadores que costumam explicar este (alimentam as perguntas sugeridas do assistente).
  relacionados?: string[];
  origem?: 'catalogo' | 'cadastrado';
  criado_em?: string;
}

export interface Jornada {
  id: string;
  nome: string;
  descricao: string;
  etapas: { id: string; nome: string }[];
  filtros: { id: string; nome: string }[];
  metrica_referencia: string;
  funil: { clientes: string; desistencias: string; abertura_p95: string; limite_abertura_segundos: number };
  campanhas_no_ar: string;
  grafico_principal: { titulo: string; esquerda: string; direita: string };
  indicadores: Indicador[];
  alertas: {
    id: string; titulo: string; mensagem: string; consulta: string; operador: '>' | '<'; limite: number; formato: Formato;
    impacto?: { mensagem: string; consulta: string; formato: Formato };
  }[];
  custo: {
    observacao: string;
    precos_referencia_usd: { por_milhao_spans: number; por_milhao_logs: number; por_mil_series_ativas_mes: number };
    consultas: { spans: string; logs: string; pontos_metrica: string; series_ativas: string };
  };
  diagnostico: { traceql: string; logs: Record<string, string> };
  assistente?: { perguntas_iniciais: string[]; relacionados_funil?: string[] };
}

export interface ConfigTorre {
  jornada_campanha: string;
  premissas: { observacao: string; ticket_medio_brl: number; custo_midia_por_sessao_brl: number };
  fator_lento: number;
  janela_normal: string;
  jornadas: { id: string; nome: string; inicio: string; fim: string }[];
  telas: Record<string, string>;
  rastreamento: { limite_atencao: number; eventos: Record<string, string>; relatorio: Record<string, string> };
  canais: { limite_atencao: number; nomes: Record<string, string> };
  glossario: Record<string, string>;
}

// Lista fechada de períodos: o cliente nunca envia uma duração livre.
export const PERIODOS: Record<string, { segundos: number; passo: number; janela: string }> = {
  '15m': { segundos: 900, passo: 30, janela: '2m' },
  '1h': { segundos: 3600, passo: 60, janela: '5m' },
  '6h': { segundos: 21600, passo: 300, janela: '10m' },
  '24h': { segundos: 86400, passo: 900, janela: '30m' },
  '7d': { segundos: 604800, passo: 3600, janela: '2h' },
};

const FUNCOES_PROMQL = new Set([
  'sum', 'avg', 'min', 'max', 'count', 'topk', 'bottomk', 'quantile', 'stddev', 'stdvar',
  'rate', 'irate', 'increase', 'delta', 'idelta', 'histogram_quantile', 'clamp_min', 'clamp_max', 'clamp',
  'abs', 'round', 'ceil', 'floor', 'sqrt', 'vector', 'scalar', 'avg_over_time', 'max_over_time', 'min_over_time',
  'sum_over_time', 'count_over_time', 'by', 'without', 'and', 'or', 'unless', 'bool', 'offset',
]);
const VALOR_FILTRO =/^[A-Za-z0-9_.\-]{1,64}$/;
const SLUG = /^[a-z][a-z0-9_]{2,39}$/;

@Injectable()
export class Catalogo implements OnModuleInit {
  private jornadas: Jornada[] = [];
  private configTorre!: ConfigTorre;
  private cadastrados: Record<string, Indicador[]> = {};
  private cacheValores = new Map<string, { em: number; valores: string[] }>();
  private readonly arquivoCadastrados = join(config.dadosDir, 'indicadores-cadastrados.json');

  constructor(private readonly fontes: Fontes) {}

  onModuleInit() {
    const doc = parse(readFileSync(config.catalogoArquivo, 'utf8'));
    if (doc?.versao !== 2 || !Array.isArray(doc.jornadas)) throw new Error('Catálogo inválido: esperado versao 2.');
    this.jornadas = doc.jornadas;
    this.configTorre = doc.torre;
    // Os ids entram em consultas: só aceita o formato de etapa/jornada (sem aspas nem chaves).
    const id = /^[a-z0-9_-]{1,40}$/;
    const t = this.configTorre;
    if (!t?.jornadas || !t.rastreamento || !t.canais) throw new Error('Catálogo inválido: falta a seção torre.');
    const ids = [...t.jornadas.flatMap((x) => [x.id, x.inicio, x.fim]), ...Object.keys(t.rastreamento.eventos), ...Object.keys(t.canais.nomes)];
    if (ids.some((x) => !id.test(x)) || !/^\d+[mh]$/.test(t.janela_normal)) throw new Error('Catálogo inválido: seção torre.');
    mkdirSync(config.dadosDir, { recursive: true });
    if (existsSync(this.arquivoCadastrados)) this.cadastrados = JSON.parse(readFileSync(this.arquivoCadastrados, 'utf8'));
  }

  torre(): ConfigTorre {
    return this.configTorre;
  }

  listar(): Jornada[] {
    return this.jornadas;
  }

  jornada(id: string): Jornada {
    const j = this.jornadas.find((x) => x.id === id);
    if (!j) throw new NotFoundException('Jornada não encontrada.');
    return j;
  }

  indicadores(j: Jornada): Indicador[] {
    return [
      ...j.indicadores.map((i) => ({ ...i, origem: 'catalogo' as const })),
      ...(this.cadastrados[j.id] ?? []).map((i) => ({ ...i, origem: 'cadastrado' as const })),
    ];
  }

  indicador(j: Jornada, id: string): Indicador {
    const i = this.indicadores(j).find((x) => x.id === id);
    if (!i) throw new NotFoundException('Indicador não encontrado.');
    return i;
  }

  // ---------- Filtros: valores validados por formato e contra o que existe no Mimir ----------
  async valoresFiltro(j: Jornada, filtro: string): Promise<string[]> {
    const chave = `${j.id}:${filtro}`;
    const c = this.cacheValores.get(chave);
    if (c && Date.now() - c.em < 60_000) return c.valores;
    const valores = (await this.fontes.promValoresLabel(filtro, j.metrica_referencia)).filter((v) => VALOR_FILTRO.test(v)).sort();
    this.cacheValores.set(chave, { em: Date.now(), valores });
    return valores;
  }

  async lerFiltros(j: Jornada, query: Record<string, unknown>, permitidos: string[] = []): Promise<Record<string, string>> {
    const ids = new Set(j.filtros.map((f) => f.id));
    for (const k of Object.keys(query)) {
      if (!ids.has(k) && !permitidos.includes(k)) throw new BadRequestException(`Parâmetro desconhecido: ${k.slice(0, 40)}`);
    }
    const escolhidos: Record<string, string> = {};
    for (const f of j.filtros) {
      const v = query[f.id];
      if (v === undefined || v === '') continue;
      if (typeof v !== 'string' || !VALOR_FILTRO.test(v)) throw new BadRequestException(`Valor inválido para ${f.nome}.`);
      if (!(await this.valoresFiltro(j, f.id)).includes(v)) throw new BadRequestException(`Valor inexistente para ${f.nome}.`);
      escolhidos[f.id] = v;
    }
    return escolhidos;
  }

  periodo(valor: unknown) {
    const p = typeof valor === 'string' ? PERIODOS[valor] : PERIODOS['1h'];
    if (valor !== undefined && !p) throw new BadRequestException('Período inválido.');
    return p ?? PERIODOS['1h'];
  }

  // Renderiza o template. Valores já validados por regex e por lista; nunca texto livre do cliente.
  renderizar(j: Jornada, consulta: string, filtros: Record<string, string>, janela: string): string {
    const matchers = j.filtros.map((f) => (filtros[f.id] ? `${f.id}="${filtros[f.id]}"` : `${f.id}=~".*"`)).join(', ');
    return consulta.replaceAll('{{filtros}}', matchers).replaceAll('{{periodo}}', janela);
  }

  // ---------- Cadastro pelo time técnico ----------
  async validarConsultaTecnica(j: Jornada, consulta: string): Promise<number | null> {
    const placeholders: string[] = consulta.match(/\{\{[^}]*\}\}/g) ?? [];
    if (!placeholders.includes('{{filtros}}') || !placeholders.includes('{{periodo}}')) {
      throw new BadRequestException('A consulta precisa usar {{filtros}} e {{periodo}}.');
    }
    if (placeholders.some((p) => p !== '{{filtros}}' && p !== '{{periodo}}')) {
      throw new BadRequestException('Só {{filtros}} e {{periodo}} são aceitos como placeholders.');
    }
    // Menor privilégio também para o técnico: só métricas da aplicação (app_*), sem seletor por __name__.
    if (/__name__/.test(consulta)) throw new BadRequestException('Seleção por __name__ não é permitida.');
    // Tira strings, matchers {...}, janelas [...] e listas de labels de by/without/on/ignoring;
    // o que sobra são funções, palavras-chave e nomes de métrica.
    const semRuido = consulta
      .replace(/"[^"]*"/g, '""')
      .replace(/\{[^}]*\}/g, '{}')
      .replace(/\[[^\]]*\]/g, '[]')
      .replace(/\b(by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g, ' ');
    const ids = semRuido.match(/[a-zA-Z_:][a-zA-Z0-9_:]*/g) ?? [];
    const metricas = ids.filter((x) => !FUNCOES_PROMQL.has(x));
    if (!metricas.length || metricas.some((m) => !m.startsWith('app_'))) {
      throw new BadRequestException('Use apenas funções PromQL e métricas da aplicação (prefixo app_).');
    }
    const existentes = new Set(await this.fontes.promNomesMetricas());
    const faltando = metricas.filter((m) => !existentes.has(m));
    if (faltando.length) throw new BadRequestException(`Métrica não encontrada no Mimir: ${faltando.join(', ').slice(0, 120)}`);

    let amostras;
    try {
      amostras = await this.fontes.promInstantaneo(this.renderizar(j, consulta, {}, '1h'));
    } catch (e) {
      if (e instanceof ConsultaInvalida) throw new BadRequestException(`O Mimir recusou a consulta: ${e.message.slice(0, 200)}`);
      throw e;
    }
    // Só agregados: um indicador precisa devolver um único número.
    if (amostras.length > 1) throw new BadRequestException(`A consulta devolveu ${amostras.length} séries; agregue com sum(...) para devolver um único número.`);
    return amostras[0]?.valor ?? null;
  }

  async cadastrar(j: Jornada, novo: Omit<Indicador, 'origem' | 'criado_em' | 'padrao'>): Promise<Indicador> {
    if (!SLUG.test(novo.id)) throw new BadRequestException('Identificador inválido.');
    if (this.indicadores(j).some((i) => i.id === novo.id)) throw new BadRequestException('Já existe um indicador com esse identificador.');
    if ((this.cadastrados[j.id]?.length ?? 0) >= 50) throw new BadRequestException('Limite de indicadores cadastrados atingido.');
    await this.validarConsultaTecnica(j, novo.consulta);
    const ind: Indicador = { ...novo, padrao: false, criado_em: new Date().toISOString() };
    this.cadastrados[j.id] = [...(this.cadastrados[j.id] ?? []), ind];
    this.salvar();
    return { ...ind, origem: 'cadastrado' };
  }

  remover(j: Jornada, id: string) {
    const lista = this.cadastrados[j.id] ?? [];
    if (!lista.some((i) => i.id === id)) throw new NotFoundException('Só indicadores cadastrados pela interface podem ser removidos.');
    this.cadastrados[j.id] = lista.filter((i) => i.id !== id);
    this.salvar();
  }

  private salvar() {
    const tmp = `${this.arquivoCadastrados}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.cadastrados, null, 2));
    renameSync(tmp, this.arquivoCadastrados);
  }
}
