// Campanhas: cadastro de contexto de negócio (não de código). Uma campanha liga um nome, a etiqueta de
// origem que o app já envia (label "campanha" das métricas), um período, um canal e uma jornada.
// A visão filtra os sinais pela etiqueta e pelo período. Ao encerrar, a visão vira um snapshot
// congelado, só com agregados, que não muda depois (o Mimir guarda os dados brutos só por 72 h).
import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Catalogo } from './catalogo';
import { config, Perfil } from './config';
import { arred } from './consultas';
import { Fontes } from './fontes';
import { Analise, Torre } from './torre';

// Mesmo formato que o Collector aceita para o label (ver otel-collector/config.yaml).
export const ETIQUETA = /^campanha_[a-z0-9_]{1,40}$/;
export const CANAIS = ['push', 'email', 'redes_sociais', 'midia_paga', 'crm', 'parceiros', 'outro'] as const;
export type Canal = (typeof CANAIS)[number];
const MAX_CAMPANHAS = 200;
const MAX_DIAS = 90;
const RETENCAO_HORAS = 72; // retenção do Mimir no laboratório (mimir/mimir.yaml)
// Números em texto no formato brasileiro (vírgula decimal).
const br = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }));
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

export interface DadosCampanha {
  nome: string;
  etiqueta: string;
  jornada: string;
  canal: Canal;
  inicio: string;
  fim: string;
  objetivo?: string;
  // Meta de conversão da jornada (0 a 1), definida pelo negócio. Abaixo dela com o app normal: causa de negócio.
  meta_conversao?: number;
}

export interface Visao {
  janela: { inicio: string; fim: string; horas: number; cobertura_completa: boolean };
  sessoes: number | null;
  clientes_inicio: number | null;
  compras: number | null;
  conversao: number | null;
  crashes: number | null;
  crashes_por_mil_sessoes: number | null;
  funil: { id: string; nome: string; clientes: number | null; desistiram: number | null; desistencia_por_100: number | null; abertura_p95: number | null; lenta: boolean }[];
  limite_abertura_segundos: number;
  mix_versao: { valor: string; fracao: number }[];
  mix_sistema: { valor: string; fracao: number }[];
  mix_dia_semana: { valor: string; fracao: number }[];
  // Veredito da Torre (técnica, dado, negócio ou sem desvio) e impacto estimado, guardados no snapshot.
  diagnostico?: Analise['veredito'];
  impacto?: Analise['impacto'];
  avisos_dados?: Analise['dados'];
  causa_provavel: { etapa: string; nome: string; abertura_p95: number; desistencia_por_100: number | null; versao_mais_lenta: string | null; p95_versao_mais_lenta: number | null; texto: string } | null;
}

export interface Snapshot extends Visao {
  congelado_em: string;
  congelado_por: Perfil;
}

export interface Campanha extends DadosCampanha {
  id: string;
  criada_em: string;
  atualizada_em: string;
  encerrada_em?: string;
  snapshot?: Snapshot;
}

@Injectable()
export class Campanhas implements OnModuleInit {
  private lista: Campanha[] = [];
  private readonly arquivo = join(config.dadosDir, 'campanhas.json');

  constructor(private readonly catalogo: Catalogo, private readonly fontes: Fontes, private readonly torre: Torre) {}

  onModuleInit() {
    if (existsSync(this.arquivo)) this.lista = JSON.parse(readFileSync(this.arquivo, 'utf8'));
  }

  status(c: Campanha): 'planejada' | 'ativa' | 'terminada' | 'encerrada' {
    if (c.snapshot) return 'encerrada';
    const agora = Date.now();
    if (agora < Date.parse(c.inicio)) return 'planejada';
    if (agora <= Date.parse(c.fim)) return 'ativa';
    return 'terminada'; // o período acabou, mas ninguém encerrou: ainda sem snapshot
  }

  // Listagem sem o snapshot (que é grande); a visão completa vem por campanha.
  listar(jornada?: string) {
    return this.lista
      .filter((c) => !jornada || c.jornada === jornada)
      .map(({ snapshot, ...c }) => ({ ...c, status: this.status({ ...c, snapshot }), tem_snapshot: !!snapshot }));
  }

  obter(id: string): Campanha {
    const c = this.lista.find((x) => x.id === id);
    if (!c) throw new NotFoundException('Campanha não encontrada.');
    return c;
  }

  criar(d: DadosCampanha): Campanha {
    if (this.lista.length >= MAX_CAMPANHAS) throw new BadRequestException(`Limite de ${MAX_CAMPANHAS} campanhas atingido.`);
    this.validar(d);
    if (this.lista.some((c) => c.etiqueta === d.etiqueta && c.jornada === d.jornada && sobrepoe(c, d))) {
      throw new ConflictException('Já existe uma campanha com essa etiqueta num período que se sobrepõe a este.');
    }
    const agora = new Date().toISOString();
    const c: Campanha = { id: randomUUID(), ...limpar(d), criada_em: agora, atualizada_em: agora };
    this.lista.unshift(c);
    this.salvar();
    return c;
  }

  editar(id: string, d: DadosCampanha): Campanha {
    const c = this.obter(id);
    if (c.snapshot) throw new ConflictException('Campanha encerrada não pode ser editada: o snapshot é congelado.');
    this.validar(d);
    if (this.lista.some((x) => x.id !== id && x.etiqueta === d.etiqueta && x.jornada === d.jornada && sobrepoe(x, d))) {
      throw new ConflictException('Já existe uma campanha com essa etiqueta num período que se sobrepõe a este.');
    }
    Object.assign(c, limpar(d), { atualizada_em: new Date().toISOString() });
    this.salvar();
    return c;
  }

  apagar(id: string) {
    const c = this.obter(id);
    if (c.snapshot) throw new ConflictException('Campanha encerrada não pode ser apagada: o snapshot é o histórico dela.');
    this.lista = this.lista.filter((x) => x !== c);
    this.salvar();
  }

  // Encerra: corta o período em "agora" (se ainda estiver no ar) e congela a visão.
  async encerrar(id: string, perfil: Perfil): Promise<Campanha> {
    const c = this.obter(id);
    if (c.snapshot) throw new ConflictException('Esta campanha já foi encerrada.');
    if (Date.now() < Date.parse(c.inicio)) throw new BadRequestException('A campanha ainda não começou.');
    const agora = new Date();
    if (Date.parse(c.fim) > agora.getTime()) c.fim = agora.toISOString();
    const visao = await this.calcular(c);
    c.snapshot = { ...visao, congelado_em: agora.toISOString(), congelado_por: perfil };
    c.encerrada_em = agora.toISOString();
    c.atualizada_em = agora.toISOString();
    this.salvar();
    return c;
  }

  // Visão: snapshot se encerrada; senão, calculada agora a partir do Mimir.
  async visao(id: string): Promise<{ campanha: ReturnType<Campanhas['listar']>[number]; visao: Visao | Snapshot; congelada: boolean }> {
    const c = this.obter(id);
    const { snapshot, ...resto } = c;
    const base = { ...resto, status: this.status(c), tem_snapshot: !!snapshot };
    if (snapshot) return { campanha: base, visao: snapshot, congelada: true };
    if (this.status(c) === 'planejada') throw new BadRequestException('A campanha ainda não começou: não há dados para mostrar.');
    return { campanha: base, visao: await this.calcular(c), congelada: false };
  }

  // Comparação de 2 a 6 campanhas da mesma jornada, normalizada por volume.
  async comparar(ids: string[]) {
    const unicos = [...new Set(ids)];
    if (unicos.length < 2 || unicos.length > 6) throw new BadRequestException('Escolha de 2 a 6 campanhas.');
    const cs = unicos.map((id) => this.obter(id));
    if (new Set(cs.map((c) => c.jornada)).size > 1) throw new BadRequestException('Só dá para comparar campanhas da mesma jornada.');
    const visoes = await Promise.all(cs.map((c) => this.visao(c.id)));
    const melhorP95 = new Map<string, number>();
    for (const v of visoes) for (const e of v.visao.funil) {
      if (e.abertura_p95 != null) melhorP95.set(e.id, Math.min(melhorP95.get(e.id) ?? Infinity, e.abertura_p95));
    }
    const conversoes = visoes.map((v) => v.visao.conversao).filter((x): x is number => x != null);
    const melhorConversao = conversoes.length ? Math.max(...conversoes) : null;
    return {
      jornada: cs[0].jornada,
      campanhas: visoes.map((v) => {
        const causa = v.visao.causa_provavel;
        const melhor = causa ? melhorP95.get(causa.etapa) : undefined;
        const nome = v.campanha.nome;
        let diagnostico: string;
        if (causa && melhor != null && causa.abertura_p95 > melhor * 2) {
          diagnostico =
            `Causa técnica provável: na ${nome}, a ${causa.nome.toLowerCase()} abriu em ${br(causa.abertura_p95)} s para 95% dos clientes, ` +
            `contra ${br(melhor)} s na melhor campanha` +
            (causa.desistencia_por_100 != null ? `; ${br(causa.desistencia_por_100)} de cada 100 clientes desistiram esperando` : '') +
            (causa.versao_mais_lenta ? `. A lentidão se concentra na versão ${causa.versao_mais_lenta} do app.` : '.');
        } else if (causa) {
          diagnostico = causa.texto;
        } else {
          diagnostico = 'Sem causa técnica aparente: as telas abriram dentro do normal.';
        }
        const v_ = v.visao;
        return {
          id: v.campanha.id,
          nome,
          etiqueta: v.campanha.etiqueta,
          canal: v.campanha.canal,
          status: v.campanha.status,
          congelada: v.congelada,
          janela: v_.janela,
          sessoes: v_.sessoes,
          conversao: v_.conversao,
          diferenca_conversao_pp: v_.conversao != null && melhorConversao != null ? arred((v_.conversao - melhorConversao) * 100, 1) : null,
          crashes_por_mil_sessoes: v_.crashes_por_mil_sessoes,
          funil: v_.funil.map((e) => ({ id: e.id, nome: e.nome, desistencia_por_100: e.desistencia_por_100, abertura_p95: e.abertura_p95, lenta: e.lenta })),
          mix_versao: v_.mix_versao,
          mix_sistema: v_.mix_sistema,
          mix_dia_semana: v_.mix_dia_semana,
          causa_tecnica: !!causa && melhor != null && causa.abertura_p95 > melhor * 2,
          diagnostico,
        };
      }),
      limite_abertura_segundos: visoes[0].visao.limite_abertura_segundos,
      nota: 'Taxas por 100 clientes e por mil sessões, para comparar campanhas de tamanhos diferentes. Confira o mix de versão, sistema e dia da semana antes de concluir.',
    };
  }

  // Nome de negócio de cada etiqueta (para mostrar "Campanha de Verão" em vez de campanha_verao).
  nomes(): Record<string, string> {
    const m: Record<string, string> = {};
    for (const c of [...this.lista].reverse()) m[c.etiqueta] = c.nome;
    return m;
  }

  metasAtivas() {
    return this.lista
      .filter((c) => this.status(c) === 'ativa' && c.meta_conversao != null)
      .map((c) => ({ etiqueta: c.etiqueta, nome: c.nome, meta: c.meta_conversao! }));
  }

  // Histórico: cada campanha com conversão, meta, problema e tipo de causa. Encerradas vêm do snapshot.
  private cacheHistorico: { em: number; dados: Awaited<ReturnType<Campanhas['calcularHistorico']>> } | null = null;
  async historico() {
    if (this.cacheHistorico && Date.now() - this.cacheHistorico.em < 60_000) return this.cacheHistorico.dados;
    const dados = await this.calcularHistorico();
    this.cacheHistorico = { em: Date.now(), dados };
    return dados;
  }

  private async calcularHistorico() {
    const alvo = this.lista.filter((c) => this.status(c) !== 'planejada').slice(0, 12);
    const linhas = await Promise.all(
      alvo.map(async (c) => {
        const v: Visao = c.snapshot ?? (await this.calcular(c).catch(() => null as unknown as Visao));
        if (!v) return null;
        const d = v.diagnostico;
        const tipo = d?.tipo ?? (v.causa_provavel ? 'tecnica' : 'sem_desvio');
        let problema = 'Nenhum';
        if (tipo === 'tecnica') problema = d?.etapa_nome ? `${d.etapa_nome} lenta no ${d.segmentos_lentos.join(' e no ')}` : v.causa_provavel?.texto ?? 'Tela lenta';
        // Uma campanha pode ter mais de um problema: o dado quebrado aparece junto da causa técnica.
        if (tipo === 'tecnica' && v.avisos_dados?.[0]) problema += `; ${v.avisos_dados[0].evento_nome.toLowerCase()} chegando ${br(v.avisos_dados[0].fracao * 100)}% do esperado`;
        else if (tipo === 'dado') problema = v.avisos_dados?.[0] ? `${v.avisos_dados[0].evento_nome} chegando ${br(v.avisos_dados[0].fracao * 100)}% do esperado` : 'Rastreamento com falha';
        else if (tipo === 'negocio') problema = 'Conversão abaixo do normal com o app normal';
        else if (tipo === 'sem_dados') problema = 'Sem dados no período';
        if (tipo !== 'tecnica' && c.meta_conversao != null && v.conversao != null && v.conversao < c.meta_conversao && tipo !== 'dado') {
          problema = d?.tipo === 'negocio' ? problema : 'Conversão abaixo da meta com o app normal';
        }
        return {
          id: c.id,
          nome: c.nome,
          etiqueta: c.etiqueta,
          canal: c.canal,
          status: this.status(c),
          inicio: v.janela.inicio,
          fim: v.janela.fim,
          horas: v.janela.horas,
          conversao: v.conversao,
          meta: c.meta_conversao ?? null,
          tipo: tipo === 'sem_desvio' && c.meta_conversao != null && v.conversao != null && v.conversao < c.meta_conversao ? 'negocio' : tipo,
          problema,
          receita_perdida_brl: v.impacto?.receita_perdida_brl ?? null,
          congelada: !!c.snapshot,
        };
      }),
    );
    return linhas.filter((x): x is NonNullable<typeof x> => !!x);
  }

  // ---------- Cálculo a partir do Mimir (só agregados) ----------
  private async calcular(c: Campanha): Promise<Visao> {
    const j = this.catalogo.jornada(c.jornada);
    const inicioMs = Date.parse(c.inicio);
    const fimMs = Math.min(Date.parse(c.fim), Date.now());
    const seg = Math.max(60, Math.round((fimMs - inicioMs) / 1000));
    const t = Math.floor(fimMs / 1000);
    const janela = `${seg}s`;
    // Filtro só pela etiqueta, já validada por regex (sem texto livre na consulta).
    const f = `campanha="${c.etiqueta}"`;
    const q = (consulta: string) => this.fontes.promInstantaneo(consulta, t);
    const funilQ = (tpl: string) => q(this.catalogo.renderizar(j, tpl, { campanha: c.etiqueta }, janela));

    const [clientes, desist, p95, sessoes, porVersao, porSO, crashes] = await Promise.all([
      funilQ(j.funil.clientes),
      funilQ(j.funil.desistencias),
      funilQ(j.funil.abertura_p95),
      q(`sum(increase(app_sessao_inicio_total{${f}}[${janela}]))`),
      q(`sum by (versao_app) (increase(app_sessao_inicio_total{${f}}[${janela}]))`),
      q(`sum by (os) (increase(app_sessao_inicio_total{${f}}[${janela}]))`),
      q(`sum(increase(app_crash_total{${f}}[${janela}]))`),
    ]);
    const analise = await this.torre.analisar({ campanha: c.etiqueta }, seg, t);
    const passo = Math.max(300, Math.ceil(seg / 500));
    const serieSessoes = await this.fontes.promIntervalo(
      `sum(increase(app_sessao_inicio_total{${f}}[${passo}s]))`, Math.floor(inicioMs / 1000) + passo, t, passo,
    );

    const por = (lista: typeof clientes, etapa: string) => lista.find((a) => a.labels.etapa === etapa)?.valor ?? null;
    const limite = j.funil.limite_abertura_segundos;
    const funil = j.etapas.map((e) => {
      const cl = por(clientes, e.id);
      const de = por(desist, e.id);
      const p = por(p95, e.id);
      // Desistência por 100 clientes que tentaram abrir a tela (os que viram + os que desistiram).
      const tentaram = (cl ?? 0) + (de ?? 0);
      return {
        id: e.id,
        nome: e.nome,
        clientes: arred(cl),
        desistiram: arred(de),
        desistencia_por_100: tentaram > 0 && de != null ? arred((de / tentaram) * 100, 1) : null,
        abertura_p95: arred(p, 1),
        lenta: p != null && p > limite,
      };
    });
    const abertura = funil[0]?.clientes ?? null;
    const compras = funil[funil.length - 1]?.clientes ?? null;
    const totalSessoes = sessoes[0]?.valor ?? null;
    const totalCrashes = crashes[0]?.valor ?? 0;

    // Causa provável: a etapa mais acima do limite de abertura; e a versão em que ela é mais lenta.
    // Só conta como causa uma tela bem acima do limite (o dobro), para não acusar variação normal.
    const pior = funil.filter((e) => (e.abertura_p95 ?? 0) > limite * 2).sort((a, b) => (b.abertura_p95 ?? 0) / limite - (a.abertura_p95 ?? 0) / limite)[0];
    let causa: Visao['causa_provavel'] = null;
    if (pior) {
      const porVersaoP95 = await q(
        `histogram_quantile(0.95, sum by (versao_app, le) (increase(app_tela_ttfd_seconds_bucket{${f}, etapa="${pior.id}"}[${janela}])))`,
      );
      const lentaVersao = porVersaoP95.filter((a) => a.valor != null).sort((a, b) => (b.valor ?? 0) - (a.valor ?? 0))[0];
      causa = {
        etapa: pior.id,
        nome: pior.nome,
        abertura_p95: pior.abertura_p95 ?? 0,
        desistencia_por_100: pior.desistencia_por_100,
        versao_mais_lenta: lentaVersao?.labels.versao_app ?? null,
        p95_versao_mais_lenta: arred(lentaVersao?.valor ?? null, 1),
        texto:
          `A ${pior.nome.toLowerCase()} abriu em ${br(pior.abertura_p95)} s para 95% dos clientes (o normal é até ${limite} s)` +
          (pior.desistencia_por_100 != null ? ` e ${br(pior.desistencia_por_100)} de cada 100 desistiram esperando` : '') +
          (lentaVersao ? `, principalmente na versão ${lentaVersao.labels.versao_app}.` : '.'),
      };
    }

    // Dia da semana no fuso do negócio (America/Sao_Paulo), a partir da série de sessões.
    const porDia = new Map<string, number>();
    for (const [ts, v] of serieSessoes[0]?.pontos ?? []) {
      if (v == null) continue;
      const dia = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(ts * 1000));
      const chave = DIAS.find((d) => dia.toLowerCase().startsWith(d.slice(0, 3))) ?? dia;
      porDia.set(chave, (porDia.get(chave) ?? 0) + v);
    }

    return {
      janela: {
        inicio: new Date(inicioMs).toISOString(),
        fim: new Date(fimMs).toISOString(),
        horas: arred(seg / 3600, 1) ?? 0,
        // Sem cobertura completa quando parte do período já saiu da retenção do Mimir.
        cobertura_completa: Date.now() - inicioMs <= RETENCAO_HORAS * 3600_000,
      },
      sessoes: arred(totalSessoes),
      clientes_inicio: abertura,
      compras,
      conversao: abertura && compras != null ? arred(compras / abertura, 4) : null,
      crashes: arred(totalCrashes),
      crashes_por_mil_sessoes: totalSessoes ? arred((totalCrashes / totalSessoes) * 1000, 2) : null,
      funil,
      limite_abertura_segundos: limite,
      mix_versao: mix(porVersao, 'versao_app'),
      mix_sistema: mix(porSO, 'os'),
      mix_dia_semana: mixMapa(porDia),
      causa_provavel: causa,
      diagnostico: analise.veredito,
      impacto: analise.impacto,
      avisos_dados: analise.dados,
    };
  }

  private validar(d: DadosCampanha) {
    this.catalogo.jornada(d.jornada);
    if (!ETIQUETA.test(d.etiqueta)) throw new BadRequestException('Etiqueta inválida: use campanha_ seguido de letras minúsculas, números ou _.');
    const ini = Date.parse(d.inicio);
    const fim = Date.parse(d.fim);
    if (Number.isNaN(ini) || Number.isNaN(fim)) throw new BadRequestException('Datas inválidas.');
    if (fim <= ini) throw new BadRequestException('O fim precisa ser depois do início.');
    if (fim - ini > MAX_DIAS * 86_400_000) throw new BadRequestException(`Uma campanha dura no máximo ${MAX_DIAS} dias.`);
    if (ini < Date.now() - 365 * 86_400_000) throw new BadRequestException('O início não pode ser de mais de um ano atrás.');
  }

  private salvar() {
    const tmp = `${this.arquivo}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.lista), { mode: 0o600 });
    renameSync(tmp, this.arquivo);
  }
}

function limpar(d: DadosCampanha): DadosCampanha {
  return {
    nome: d.nome.trim(),
    etiqueta: d.etiqueta,
    jornada: d.jornada,
    canal: d.canal,
    inicio: new Date(d.inicio).toISOString(),
    fim: new Date(d.fim).toISOString(),
    ...(d.objetivo?.trim() ? { objetivo: d.objetivo.trim() } : {}),
    ...(d.meta_conversao != null ? { meta_conversao: d.meta_conversao } : {}),
  };
}

function sobrepoe(a: { inicio: string; fim: string }, b: { inicio: string; fim: string }) {
  return Date.parse(a.inicio) < Date.parse(b.fim) && Date.parse(b.inicio) < Date.parse(a.fim);
}

function mix(amostras: { labels: Record<string, string>; valor: number | null }[], label: string) {
  const total = amostras.reduce((n, a) => n + (a.valor ?? 0), 0);
  if (!total) return [];
  return amostras
    .filter((a) => (a.valor ?? 0) > 0)
    .map((a) => ({ valor: a.labels[label] ?? '—', fracao: arred((a.valor ?? 0) / total, 3) ?? 0 }))
    .sort((a, b) => b.fracao - a.fracao);
}

function mixMapa(m: Map<string, number>) {
  const total = [...m.values()].reduce((a, b) => a + b, 0);
  if (!total) return [];
  return DIAS.filter((d) => m.has(d)).map((d) => ({ valor: d, fracao: arred((m.get(d) ?? 0) / total, 3) ?? 0 }));
}

