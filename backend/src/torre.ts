// Torre de Controle (Proposta v2.1): responde "a queda foi técnica, e quanto custou?".
// Tudo aqui é agregado por etapa, sistema, versão, campanha, evento ou canal: nenhum cliente individual.
// As consultas são montadas a partir do catálogo (ids validados ao carregar) e de filtros já validados.
import { Injectable } from '@nestjs/common';
import { Catalogo, ConfigTorre, Jornada } from './catalogo';
import { Amostra, Fontes } from './fontes';
import { arred } from './consultas';
import { Perfil } from './config';

const FUSO = 'America/Sao_Paulo';
const br = (v: number | null | undefined, casas = 1) => (v == null ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: casas }));
const pct = (v: number | null | undefined) => (v == null ? '—' : `${br(v * 100, v < 0.1 ? 1 : 0)}%`);
const reais = (v: number) =>
  v >= 1e6 ? `R$ ${br(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${br(v / 1e3, 0)} mil` : `R$ ${br(v, 0)}`;
const horaBr = (t: number) => new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: FUSO }).format(new Date(t * 1000)).replace(':', 'h');
const nomeSO = (os: string) => (os === 'android' ? 'Android' : os === 'ios' ? 'iOS' : os);
const minusc = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const segundosJanela = (j: string) => Number(j.slice(0, -1)) * (j.endsWith('h') ? 3600 : 60);

type Tipo = 'tecnica' | 'dado' | 'negocio' | 'sem_desvio' | 'sem_dados';
type Seg = { os: string; versao: string };

export interface EtapaAnalise {
  id: string;
  nome: string;
  clientes: number | null; // viram a tela
  pediram: number | null; // viram + desistiram esperando
  desistiram: number | null;
  desistencia_por_100: number | null;
  avancaram: number | null; // viram esta / viram a anterior
  avancaram_normal: number | null;
  abertura_p95: number | null;
  abertura_p95_normal: number | null;
  erros_por_100: number | null;
  lenta: boolean;
}

export interface Analise {
  janela: { segundos: number; fim: string };
  filtros: Record<string, string>;
  limite_abertura_segundos: number;
  etapas: EtapaAnalise[];
  conversao: number | null;
  conversao_normal: number | null;
  sessoes: number | null;
  veredito: {
    tipo: Tipo;
    titulo: string;
    confianca: 'alta' | 'média' | null;
    texto: string;
    etapa: string | null;
    etapa_nome: string | null;
    segmentos_lentos: string[];
    desde: string | null;
    evidencias: string[];
  };
  impacto: {
    desistencias_a_mais: number;
    compras_perdidas: number;
    receita_perdida_brl: number;
    midia_sem_retorno_brl: number;
    premissas: string[];
  } | null;
  dados: AvisoDado[];
}

export interface AvisoDado {
  campanha: string;
  evento: string;
  evento_nome: string;
  recebido: number;
  esperado: number;
  fracao: number;
  texto: string;
}

@Injectable()
export class Torre {
  // Quem assumiu cada alerta (só em memória: é estado de trabalho, não histórico).
  private assumidos = new Map<string, { perfil: Perfil; em: string }>();

  constructor(private readonly catalogo: Catalogo, private readonly fontes: Fontes) {}

  get cfg(): ConfigTorre {
    return this.catalogo.torre();
  }

  jornada(): Jornada {
    return this.catalogo.jornada(this.cfg.jornada_campanha);
  }

  private F(filtros: Record<string, string>) {
    return this.catalogo.renderizar(this.jornada(), '{{filtros}}', filtros, '');
  }

  private q(consulta: string, tempo?: number) {
    return this.fontes.promInstantaneo(consulta, tempo);
  }

  // Leitura de uma consulta montada pelo backend (catálogo); nunca texto vindo do cliente.
  amostras(consulta: string) {
    return this.q(consulta);
  }

  valor(consulta: string) {
    return this.um(consulta);
  }

  private async um(consulta: string, tempo?: number) {
    return (await this.q(consulta, tempo))[0]?.valor ?? null;
  }

  // ---------- Análise da jornada da campanha: veredito, funil com saúde e impacto ----------
  async analisar(filtros: Record<string, string>, segundos: number, tempo?: number): Promise<Analise> {
    const j = this.jornada();
    const cfg = this.cfg;
    const limite = j.funil.limite_abertura_segundos;
    const lento = limite * cfg.fator_lento;
    const fim = tempo ?? Math.floor(Date.now() / 1000);
    const P = `${segundos}s`;
    const B = segundosJanela(cfg.janela_normal) > segundos ? cfg.janela_normal : P;
    const F = this.F(filtros);
    // O "normal" é a jornada inteira (todas as origens), não só a campanha filtrada.
    const FN = this.F({ ...filtros, campanha: '' });
    const rx = j.etapas.map((e) => e.id).join('|');
    const porSeg = 'etapa, os, versao_app';
    const [viram, desist, p95s, p95e, erros, sessoes, viramN, desistN, p95N] = await Promise.all([
      this.q(`sum by (${porSeg}) (increase(app_jornada_etapa_total{etapa=~"${rx}", ${F}}[${P}]))`, fim),
      this.q(`sum by (${porSeg}) (increase(app_tela_abandono_total{etapa=~"${rx}", ${F}}[${P}]))`, fim),
      this.q(`histogram_quantile(0.95, sum by (${porSeg}, le) (increase(app_tela_ttfd_seconds_bucket{etapa=~"${rx}", ${F}}[${P}])))`, fim),
      this.q(`histogram_quantile(0.95, sum by (etapa, le) (increase(app_tela_ttfd_seconds_bucket{etapa=~"${rx}", ${F}}[${P}])))`, fim),
      this.q(`sum by (etapa) (increase(app_requisicao_erro_total{etapa=~"${rx}", ${F}}[${P}]))`, fim),
      this.q(`sum by (campanha) (increase(app_sessao_inicio_total{${F}}[${P}]))`, fim),
      this.q(`sum by (${porSeg}) (increase(app_jornada_etapa_total{etapa=~"${rx}", ${FN}}[${B}]))`, fim),
      this.q(`sum by (${porSeg}) (increase(app_tela_abandono_total{etapa=~"${rx}", ${FN}}[${B}]))`, fim),
      this.q(`histogram_quantile(0.95, sum by (${porSeg}, le) (increase(app_tela_ttfd_seconds_bucket{etapa=~"${rx}", ${FN}}[${B}])))`, fim),
    ]);

    const chave = (a: Amostra) => `${a.labels.os ?? ''}|${a.labels.versao_app ?? ''}`;
    const mapa = (lista: Amostra[]) => {
      const m = new Map<string, Map<string, number>>();
      for (const a of lista) {
        if (a.valor == null || Number.isNaN(a.valor)) continue;
        const e = a.labels.etapa;
        if (!m.has(e)) m.set(e, new Map());
        m.get(e)!.set(chave(a), (m.get(e)!.get(chave(a)) ?? 0) + a.valor);
      }
      return m;
    };
    const [mV, mD, mP, mVN, mDN, mPN] = [viram, desist, p95s, viramN, desistN, p95N].map(mapa);
    const soma = (m: Map<string, Map<string, number>>, e: string, segs?: Set<string>) => {
      let t = 0;
      for (const [k, v] of m.get(e) ?? []) if (!segs || segs.has(k)) t += v;
      return t;
    };
    const segsDe = (...ms: Map<string, Map<string, number>>[]) => {
      const s = new Set<string>();
      for (const m of ms) for (const sub of m.values()) for (const k of sub.keys()) s.add(k);
      return s;
    };
    const todosN = segsDe(mVN, mDN);
    // Segmentos saudáveis numa etapa: os que abrem a tela abaixo do limite de lentidão no período normal.
    const saudaveisN = (e: string) => new Set([...todosN].filter((k) => (mPN.get(e)?.get(k) ?? 0) <= lento));
    const p95Medio = (m: Map<string, Map<string, number>>, peso: Map<string, Map<string, number>>, e: string, segs: Set<string>) => {
      let n = 0, d = 0;
      for (const k of segs) {
        const p = m.get(e)?.get(k), w = peso.get(e)?.get(k) ?? 0;
        if (p != null && !Number.isNaN(p) && w > 0) { n += p * w; d += w; }
      }
      return d ? n / d : null;
    };

    const etapas: EtapaAnalise[] = j.etapas.map((e, i) => {
      const v = soma(mV, e.id), d = soma(mD, e.id);
      const pediram = v + d;
      const ant = i > 0 ? soma(mV, j.etapas[i - 1].id) : null;
      const sN = saudaveisN(e.id);
      const vN = soma(mVN, e.id, sN), antN = i > 0 ? soma(mVN, j.etapas[i - 1].id, sN) : null;
      const p95 = p95e.find((a) => a.labels.etapa === e.id)?.valor ?? null;
      const er = erros.find((a) => a.labels.etapa === e.id)?.valor ?? 0;
      return {
        id: e.id,
        nome: e.nome,
        clientes: arred(v),
        pediram: i > 0 ? arred(pediram) : null,
        desistiram: i > 0 ? arred(d) : null,
        desistencia_por_100: i > 0 && pediram > 0 ? arred((d / pediram) * 100, 1) : null,
        avancaram: ant ? arred(v / ant, 3) : null,
        avancaram_normal: antN ? arred(vN / antN, 3) : null,
        abertura_p95: arred(p95 != null && Number.isFinite(p95) ? p95 : null, 1),
        abertura_p95_normal: arred(p95Medio(mPN, mVN, e.id, sN), 1),
        erros_por_100: pediram > 0 ? arred((er / pediram) * 100, 1) : null,
        lenta: p95 != null && p95 > lento,
      };
    });

    const primeiro = etapas[0], ultimo = etapas[etapas.length - 1];
    const conversao = primeiro.clientes ? (ultimo.clientes ?? 0) / primeiro.clientes : null;
    // Conversão normal: segmentos que abrem todas as telas no tempo.
    const saudaveisTodas = new Set([...todosN].filter((k) => j.etapas.every((e) => (mPN.get(e.id)?.get(k) ?? 0) <= lento)));
    const iniN = soma(mVN, primeiro.id, saudaveisTodas);
    const conversaoNormal = iniN ? soma(mVN, ultimo.id, saudaveisTodas) / iniN : null;
    const totalSessoes = sessoes.reduce((n, a) => n + (a.valor ?? 0), 0);
    const sessoesPagas = sessoes.filter((a) => a.labels.campanha && a.labels.campanha !== 'organico').reduce((n, a) => n + (a.valor ?? 0), 0);

    const dados = await this.avisosDados(filtros.campanha ? [filtros.campanha] : null, segundos, fim);
    const base = {
      janela: { segundos, fim: new Date(fim * 1000).toISOString() },
      filtros,
      limite_abertura_segundos: limite,
      etapas,
      conversao: arred(conversao, 4),
      conversao_normal: arred(conversaoNormal, 4),
      sessoes: arred(totalSessoes),
      dados,
    };
    if (!primeiro.clientes) {
      return { ...base, impacto: null, veredito: vazio('sem_dados', 'Sem dados no período', 'Ainda não há clientes nesta jornada com os filtros escolhidos.') };
    }

    // 1) Causa técnica: a etapa com segmentos (sistema + versão) que abrem bem acima do limite.
    type Cand = { i: number; segs: (Seg & { pediram: number; p95: number })[]; excesso: number; taxaNormal: number };
    let cand: Cand | null = null;
    j.etapas.forEach((e, i) => {
      if (i === 0) return;
      const segs: Cand['segs'] = [];
      for (const k of segsDe(mV, mD)) {
        const p = mP.get(e.id)?.get(k);
        const ped = (mV.get(e.id)?.get(k) ?? 0) + (mD.get(e.id)?.get(k) ?? 0);
        if (p != null && p > lento && ped >= 10) {
          const [os, versao] = k.split('|');
          segs.push({ os, versao, pediram: ped, p95: p });
        }
      }
      if (!segs.length) return;
      const sN = saudaveisN(e.id);
      const pedN = soma(mVN, e.id, sN) + soma(mDN, e.id, sN);
      const taxaNormal = pedN ? soma(mDN, e.id, sN) / pedN : 0;
      const ped = etapas[i].pediram ?? 0;
      const excesso = Math.max(0, (etapas[i].desistiram ?? 0) - ped * taxaNormal);
      if (!cand || excesso > cand.excesso) cand = { i, segs: segs.sort((a, b) => b.pediram - a.pediram), excesso, taxaNormal };
    });

    if (cand) {
      const c: Cand = cand;
      const e = etapas[c.i];
      const segTexto = c.segs.slice(0, 2).map((s) => `${nomeSO(s.os)} ${s.versao}`);
      const maior = c.segs[0];
      const taxaAtual = (e.desistencia_por_100 ?? 0) / 100;
      // Contraste: há clientes em outro sistema ou versão abrindo a mesma tela no tempo normal.
      const contraste = [...segsDe(mV, mD)].some((k) => {
        const p = mP.get(e.id)?.get(k);
        const ped = (mV.get(e.id)?.get(k) ?? 0) + (mD.get(e.id)?.get(k) ?? 0);
        return p != null && p <= lento && ped >= 10;
      });
      const confianca = taxaAtual > c.taxaNormal * 2 && contraste ? 'alta' : 'média';
      const desde = await this.desde(e.id, maior, F, segundos, fim, lento);
      const outrasNormais = etapas.every((x, k) => k === c.i || !x.lenta);
      const p95Seg = Math.max(...c.segs.map((s) => s.p95));
      const texto =
        `${desde ? `Desde as ${horaBr(desde)}, a` : 'A'} desistência na ${minusc(e.nome)} subiu de ${pct(c.taxaNormal)} para ${pct(taxaAtual)}, ` +
        `no mesmo horário em que essa tela passou a levar ${br(p95Seg, 0)} segundos para abrir no ${segTexto.join(' e no ')}. ` +
        (outrasNormais ? 'A oferta e as outras etapas seguem normais.' : 'Outras etapas também estão lentas: veja o funil.');
      // Impacto: desistências acima do normal, convertidas em compras e receita pelas premissas.
      const sN = saudaveisN(e.id);
      const vEtapaN = soma(mVN, e.id, sN);
      const convPos = vEtapaN ? soma(mVN, ultimo.id, sN) / vEtapaN : 0;
      const comprasPerdidas = c.excesso * convPos;
      const fracaoPaga = totalSessoes ? sessoesPagas / totalSessoes : 0;
      const p = cfg.premissas;
      return {
        ...base,
        veredito: {
          tipo: 'tecnica',
          titulo: 'Causa provável: técnica',
          confianca,
          texto,
          etapa: e.id,
          etapa_nome: e.nome,
          segmentos_lentos: segTexto,
          desde: desde ? new Date(desde * 1000).toISOString() : null,
          evidencias: [
            `${e.nome}: abre em ${br(p95Seg, 0)} s no ${segTexto.join(' e no ')} (normal ${br(e.abertura_p95_normal)} s).`,
            `Desistência nessa etapa: ${pct(taxaAtual)} (normal ${pct(c.taxaNormal)}).`,
            contraste ? 'Clientes em outros sistemas ou versões abrem a mesma tela no tempo normal.' : 'Todos os sistemas e versões estão lentos nessa etapa.',
            outrasNormais ? 'As outras etapas abrem no tempo normal.' : 'Há outras etapas lentas.',
          ],
        },
        impacto: {
          desistencias_a_mais: Math.round(c.excesso),
          compras_perdidas: Math.round(comprasPerdidas),
          receita_perdida_brl: Math.round(comprasPerdidas * p.ticket_medio_brl),
          midia_sem_retorno_brl: Math.round(c.excesso * fracaoPaga * p.custo_midia_por_sessao_brl),
          premissas: [
            `Normalmente ${pct(1 - c.taxaNormal)} de quem pede a ${minusc(e.nome)} consegue vê-la.`,
            `${pct(convPos)} de quem vê essa tela compra.`,
            `Ticket médio fictício de R$ ${br(p.ticket_medio_brl, 2)}.`,
            `Mídia: ${pct(fracaoPaga)} das sessões vieram de campanha; custo fictício de R$ ${br(p.custo_midia_por_sessao_brl, 2)} por sessão.`,
          ],
        },
      };
    }

    // 2) Dado quebrado na campanha filtrada: o relatório dela não é confiável.
    if (filtros.campanha && dados.length) {
      const d = dados[0];
      return {
        ...base,
        impacto: null,
        veredito: {
          tipo: 'dado', titulo: 'Causa provável: dado', confianca: 'alta', texto: d.texto, etapa: null, etapa_nome: null,
          segmentos_lentos: [], desde: null,
          evidencias: dados.map((x) => `${x.evento_nome}: ${pct(x.fracao)} do esperado chegando.`).concat('As telas da jornada abrem no tempo normal.'),
        },
      };
    }

    // 3) App normal e conversão abaixo do normal: causa provável de negócio (oferta, público, mensagem).
    if (conversao != null && conversaoNormal && conversao < conversaoNormal * 0.85) {
      const queda = etapas
        .filter((x) => x.avancaram != null && x.avancaram_normal)
        .map((x) => ({ x, rel: (x.avancaram ?? 0) / (x.avancaram_normal ?? 1) }))
        .sort((a, b) => a.rel - b.rel)[0];
      const anterior = queda ? etapas[etapas.findIndex((y) => y.id === queda.x.id) - 1] : null;
      return {
        ...base,
        impacto: null,
        veredito: {
          tipo: 'negocio', titulo: 'Causa provável: negócio', confianca: 'média',
          texto:
            `O app está normal nesta jornada: as telas abrem no tempo e sem erros acima do normal. ` +
            (queda && anterior
              ? `A queda está em quem segue da ${minusc(anterior.nome)} para a ${minusc(queda.x.nome)} (${pct(queda.x.avancaram)} contra ${pct(queda.x.avancaram_normal)} normalmente). `
              : '') +
            'Causa provável: oferta, público ou mensagem da campanha.',
          etapa: queda?.x.id ?? null, etapa_nome: queda?.x.nome ?? null, segmentos_lentos: [], desde: null,
          evidencias: [
            `Conversão ${pct(conversao)} contra ${pct(conversaoNormal)} normalmente.`,
            'Nenhuma tela abre acima do limite e não há aumento de erros.',
          ],
        },
      };
    }

    return {
      ...base,
      impacto: null,
      veredito: vazio('sem_desvio', 'Sem desvio', `As telas abrem no tempo normal e a conversão (${pct(conversao)}) está dentro do esperado (${pct(conversaoNormal)}).`),
    };
  }

  // Primeiro instante do período em que o segmento passou do limite de lentidão.
  private async desde(etapa: string, seg: Seg, F: string, segundos: number, fim: number, lento: number): Promise<number | null> {
    const passo = Math.max(30, Math.ceil(segundos / 60));
    const serie = await this.fontes.promIntervalo(
      `histogram_quantile(0.95, sum by (le) (increase(app_tela_ttfd_seconds_bucket{etapa="${etapa}", os="${seg.os}", versao_app="${seg.versao}", ${F}}[${Math.max(120, passo * 2)}s])))`,
      fim - segundos, fim, passo,
    );
    const p = (serie[0]?.pontos ?? []).find(([, v]) => v != null && v > lento);
    return p ? p[0] : null;
  }

  // ---------- Saúde do rastreamento (F11) ----------
  async rastreamento(segundos: number, tempo?: number) {
    const P = `${segundos}s`;
    const [esp, rec] = await Promise.all([
      this.q(`sum by (campanha, evento) (increase(app_rastreamento_esperado_total[${P}]))`, tempo),
      this.q(`sum by (campanha, evento) (increase(app_rastreamento_recebido_total[${P}]))`, tempo),
    ]);
    const cfg = this.cfg.rastreamento;
    const r = (c: string, e: string) => rec.find((a) => a.labels.campanha === c && a.labels.evento === e)?.valor ?? 0;
    const porEvento = Object.entries(cfg.eventos).map(([evento, nome]) => {
      const e = esp.filter((a) => a.labels.evento === evento).reduce((n, a) => n + (a.valor ?? 0), 0);
      const rr = rec.filter((a) => a.labels.evento === evento).reduce((n, a) => n + (a.valor ?? 0), 0);
      return { evento, evento_nome: nome, campanha: null as string | null, esperado: Math.round(e), recebido: Math.round(rr), fracao: e ? arred(rr / e, 3) : null };
    });
    const porCampanha = esp
      .filter((a) => a.labels.campanha !== 'organico' && (a.valor ?? 0) >= 20)
      .map((a) => ({
        evento: a.labels.evento,
        evento_nome: cfg.eventos[a.labels.evento] ?? a.labels.evento,
        campanha: a.labels.campanha,
        esperado: Math.round(a.valor ?? 0),
        recebido: Math.round(r(a.labels.campanha, a.labels.evento)),
        fracao: arred(r(a.labels.campanha, a.labels.evento) / (a.valor || 1), 3),
      }));
    return { limite_atencao: cfg.limite_atencao, por_evento: porEvento, por_campanha: porCampanha };
  }

  async avisosDados(campanhas: string[] | null, segundos: number, tempo?: number): Promise<AvisoDado[]> {
    const r = await this.rastreamento(Math.max(60, segundos), tempo);
    const cfg = this.cfg.rastreamento;
    return r.por_campanha
      .filter((x) => x.fracao != null && x.fracao < cfg.limite_atencao && (!campanhas || campanhas.includes(x.campanha!)))
      .map((x) => ({
        campanha: x.campanha!,
        evento: x.evento,
        evento_nome: x.evento_nome,
        recebido: x.recebido,
        esperado: x.esperado,
        fracao: x.fracao!,
        texto:
          `Só ${pct(x.fracao)} dos eventos de ${minusc(x.evento_nome)} estão chegando. ` +
          (x.evento === 'desinstalacao' ? 'A campanha parece reter mais clientes do que retém. ' : '') +
          `Não use o relatório de ${cfg.relatorio[x.evento] ?? 'resultado'} dela até normalizar.`,
      }));
  }

  // ---------- Saúde dos canais de disparo (F17) ----------
  async canais(segundos: number) {
    const P = `${segundos}s`;
    const [env, ent] = await Promise.all([
      this.q(`sum by (canal) (increase(app_canal_enviado_total[${P}]))`),
      this.q(`sum by (canal) (increase(app_canal_entregue_total[${P}]))`),
    ]);
    const cfg = this.cfg.canais;
    return {
      limite_atencao: cfg.limite_atencao,
      canais: Object.entries(cfg.nomes).map(([canal, nome]) => {
        const e = env.find((a) => a.labels.canal === canal)?.valor ?? 0;
        const d = ent.find((a) => a.labels.canal === canal)?.valor ?? 0;
        return { canal, nome, enviadas: Math.round(e), entregues: Math.round(d), fracao: e ? arred(d / e, 3) : null };
      }),
    };
  }

  // ---------- Visão geral das jornadas (F1) ----------
  async jornadas(filtros: Record<string, string>, segundos: number, analise: Analise) {
    const F = this.F(filtros);
    const P = `${segundos}s`;
    const B = this.cfg.janela_normal;
    return Promise.all(
      this.cfg.jornadas.map(async (x) => {
        if (x.id === this.cfg.jornada_campanha) {
          const v = analise.veredito;
          // Falha técnica confirmada (confiança alta) ou conversão muito abaixo do normal: crítico.
          const critico = v.tipo === 'tecnica' && (v.confianca === 'alta' || (analise.conversao ?? 0) < (analise.conversao_normal ?? 0) * 0.6);
          return {
            id: x.id, nome: x.nome, conversao: analise.conversao, normal: analise.conversao_normal,
            status: critico ? 'critico' : v.tipo === 'tecnica' || v.tipo === 'negocio' ? 'atencao' : analise.conversao == null ? 'sem_dados' : 'normal',
            resumo: v.tipo === 'tecnica'
              ? `Clientes desistindo na ${minusc(v.etapa_nome ?? '')}${v.desde ? ` desde ${horaBr(Date.parse(v.desde) / 1000)}` : ''}`
              : v.tipo === 'negocio' ? 'Conversão abaixo do normal, app normal' : 'Sem alteração',
          };
        }
        const conv = (jan: string) => `sum(increase(app_jornada_etapa_total{etapa="${x.fim}", ${F}}[${jan}])) / sum(increase(app_jornada_etapa_total{etapa="${x.inicio}", ${F}}[${jan}]))`;
        const err = (jan: string) => `sum(increase(app_requisicao_erro_total{jornada="${x.id}", ${F}}[${jan}])) / sum(increase(app_jornada_etapa_total{etapa="${x.inicio}", ${F}}[${jan}]))`;
        const [c, cN, e, eN] = await Promise.all([this.um(conv(P)), this.um(conv(B)), this.um(err(P)), this.um(err(B))]);
        const vezes = e != null && eN ? e / eN : null;
        let status = 'normal', resumo = 'Sem alteração';
        if (c == null) { status = 'sem_dados'; resumo = 'Sem dados no período'; }
        else if (cN && c < cN * 0.6) { status = 'critico'; resumo = 'Conversão muito abaixo do normal'; }
        else if (vezes != null && vezes >= 2) { status = 'atencao'; resumo = `Erros ${br(vezes, 0)} vezes acima do normal`; }
        else if (cN && c < cN * 0.92) { status = 'atencao'; resumo = 'Conversão abaixo do normal'; }
        return { id: x.id, nome: x.nome, conversao: arred(c, 4), normal: arred(cN, 4), status, resumo, erros_vezes_normal: arred(vezes, 1) };
      }),
    );
  }

  // ---------- Telas das jornadas: tempo para abrir e erros por tela ----------
  async telas(filtros: Record<string, string>, segundos: number, analise: Analise) {
    const j = this.jornada();
    const F = this.F(filtros);
    const P = `${segundos}s`;
    const curtas = this.cfg.jornadas.filter((x) => x.id !== j.id);
    const ids = curtas.flatMap((x) => [x.inicio, x.fim]).join('|');
    const [p95, erros, vistas] = await Promise.all([
      this.q(`histogram_quantile(0.95, sum by (etapa, le) (increase(app_tela_ttfd_seconds_bucket{etapa=~"${ids}", ${F}}[${P}])))`),
      this.q(`sum by (etapa) (increase(app_requisicao_erro_total{etapa=~"${ids}", ${F}}[${P}]))`),
      this.q(`sum by (etapa) (increase(app_jornada_etapa_total{etapa=~"${ids}", ${F}}[${P}]))`),
    ]);
    const limite = j.funil.limite_abertura_segundos;
    const status = (p: number | null, e: number | null) =>
      p == null ? 'sem_dados' : p > limite * this.cfg.fator_lento ? 'critico' : p > limite || (e ?? 0) > 2 ? 'atencao' : 'normal';
    const linhas = analise.etapas.slice(1).map((e) => ({
      tela: e.nome, jornada: this.cfg.jornadas.find((x) => x.id === j.id)?.nome ?? j.nome,
      abertura_p95: e.abertura_p95, erros_por_100: e.erros_por_100, status: status(e.abertura_p95, e.erros_por_100),
    }));
    for (const x of curtas) {
      const v = vistas.find((a) => a.labels.etapa === x.inicio)?.valor ?? 0;
      const er = erros.find((a) => a.labels.etapa === x.inicio)?.valor ?? 0;
      const p = p95.find((a) => a.labels.etapa === x.inicio)?.valor ?? null;
      const e100 = v ? arred((er / v) * 100, 1) : null;
      linhas.push({ tela: this.cfg.telas[x.inicio] ?? x.inicio, jornada: x.nome, abertura_p95: arred(p, 1), erros_por_100: e100, status: status(p, e100) });
    }
    const ordem: Record<string, number> = { critico: 0, atencao: 1, normal: 2, sem_dados: 3 };
    return linhas.sort((a, b) => ordem[a.status] - ordem[b.status]);
  }

  // ---------- Conversão por sistema e versão (F15 parcial) ----------
  async porVersao(filtros: Record<string, string>, segundos: number) {
    const j = this.jornada();
    const F = this.F(filtros);
    const P = `${segundos}s`;
    const [ini, fim] = await Promise.all([
      this.q(`sum by (os, versao_app) (increase(app_jornada_etapa_total{etapa="${j.etapas[0].id}", ${F}}[${P}]))`),
      this.q(`sum by (os, versao_app) (increase(app_jornada_etapa_total{etapa="${j.etapas[j.etapas.length - 1].id}", ${F}}[${P}]))`),
    ]);
    const total = ini.reduce((n, a) => n + (a.valor ?? 0), 0);
    return ini
      .filter((a) => (a.valor ?? 0) > 0)
      .map((a) => {
        const f = fim.find((b) => b.labels.os === a.labels.os && b.labels.versao_app === a.labels.versao_app)?.valor ?? 0;
        return { rotulo: `${nomeSO(a.labels.os)} ${a.labels.versao_app}`, os: a.labels.os, versao: a.labels.versao_app, fracao_clientes: arred((a.valor ?? 0) / total, 3), conversao: arred(f / (a.valor || 1), 4) };
      })
      .sort((a, b) => (b.fracao_clientes ?? 0) - (a.fracao_clientes ?? 0))
      .slice(0, 8);
  }

  // ---------- Linha do tempo (F8): tempo para abrir a tela, com campanhas e versões marcadas ----------
  async linhaDoTempo(filtros: Record<string, string>, segundos: number, etapa: string, nomesCampanhas: Record<string, string>) {
    const j = this.jornada();
    const F = this.F(filtros);
    const fim = Math.floor(Date.now() / 1000);
    const inicio = fim - segundos;
    const passo = Math.max(30, Math.ceil(segundos / 90));
    const jan = `${Math.max(120, passo * 2)}s`;
    const [porSO, campanhas, versoes] = await Promise.all([
      this.fontes.promIntervalo(`histogram_quantile(0.95, sum by (os, le) (increase(app_tela_ttfd_seconds_bucket{etapa="${etapa}", ${F}}[${jan}])))`, inicio, fim, passo),
      this.fontes.promIntervalo(`sum by (campanha) (increase(app_sessao_inicio_total{campanha!="organico", ${F}}[${jan}]))`, inicio, fim, passo),
      this.fontes.promIntervalo(`sum by (versao_app) (increase(app_sessao_inicio_total{${F}}[${jan}]))`, inicio, fim, passo),
    ]);
    // Marca o primeiro instante em que uma campanha ou versão aparece (só se ela não existia no começo do período).
    const marcos: { t: number; tipo: 'campanha' | 'versao'; rotulo: string }[] = [];
    // O Prometheus omite pontos vazios: compara com o primeiro ponto de qualquer série do período.
    const inicioDados = Math.min(...[...porSO, ...campanhas, ...versoes].map((x) => x.pontos[0]?.[0] ?? Infinity));
    const primeiro = (s: { pontos: [number, number | null][] }) => {
      const p = s.pontos.find(([, v]) => (v ?? 0) > 0.5);
      return p && p[0] > inicioDados + passo * 2 ? p[0] : null;
    };
    for (const s of campanhas) {
      const t = primeiro(s);
      if (t) marcos.push({ t, tipo: 'campanha', rotulo: `${nomesCampanhas[s.labels.campanha] ?? s.labels.campanha} no ar` });
    }
    for (const s of versoes) {
      const t = primeiro(s);
      if (t) marcos.push({ t, tipo: 'versao', rotulo: `Versão ${s.labels.versao_app}` });
    }
    return {
      etapa,
      etapa_nome: j.etapas.find((e) => e.id === etapa)?.nome ?? etapa,
      limite_abertura_segundos: j.funil.limite_abertura_segundos,
      inicio, fim,
      series: porSO.map((s) => ({ rotulo: nomeSO(s.labels.os), pontos: s.pontos.map(([t, v]) => [t, v != null && Number.isFinite(v) ? arred(v, 1) : null]) })),
      marcos: marcos.sort((a, b) => a.t - b.t).slice(0, 8),
    };
  }

  // ---------- Central de alertas (F10) ----------
  async alertas(filtros: Record<string, string>, segundos: number, analise: Analise, jornadas: Awaited<ReturnType<Torre['jornadas']>>, canais: Awaited<ReturnType<Torre['canais']>>, nomesCampanhas: Record<string, string>, metas: { etiqueta: string; nome: string; meta: number }[]) {
    const agora = new Date().toISOString();
    const lista: { id: string; severidade: 'critico' | 'atencao'; tipo: 'App' | 'Campanha' | 'Dados' | 'Canal'; titulo: string; texto: string; impacto: string; acao: string; em: string; assumido?: { perfil: Perfil; em: string } }[] = [];
    const v = analise.veredito;
    if (v.tipo === 'tecnica') {
      const nomeJ = this.cfg.jornadas.find((x) => x.id === this.cfg.jornada_campanha)?.nome ?? 'Jornada da campanha';
      lista.push({
        id: `tecnica:${v.etapa}`, severidade: 'critico', tipo: 'Campanha',
        titulo: `${nomeJ}: ${pct((analise.etapas.find((e) => e.id === v.etapa)?.desistencia_por_100 ?? 0) / 100)} desistem na ${minusc(v.etapa_nome ?? '')}`,
        texto: v.texto, impacto: analise.impacto ? `Cerca de ${reais(analise.impacto.receita_perdida_brl)} no período (estimativa)` : '',
        acao: 'Acionar o time técnico com a evidência', em: v.desde ?? agora,
      });
    }
    for (const x of jornadas) {
      if (x.id === this.cfg.jornada_campanha || x.status === 'normal' || x.status === 'sem_dados') continue;
      lista.push({
        id: `jornada:${x.id}`, severidade: x.status === 'critico' ? 'critico' : 'atencao', tipo: 'App',
        titulo: `${x.nome}: ${minusc(x.resumo)}`,
        texto: `A conversão está em ${pct(x.conversao)} contra ${pct(x.normal)} normalmente. Afeta todas as campanhas.`,
        impacto: '', acao: 'Acionar o time técnico', em: agora,
      });
    }
    for (const d of analise.dados) {
      lista.push({
        id: `dado:${d.campanha}:${d.evento}`, severidade: 'atencao', tipo: 'Dados',
        titulo: `${nomesCampanhas[d.campanha] ?? d.campanha}: ${minusc(d.evento_nome)} chegando ${pct(d.fracao)} do esperado`,
        texto: d.texto, impacto: 'Sem perda de venda; risco de decisão errada', acao: 'Avisar o time de dados', em: agora,
      });
    }
    for (const c of canais.canais) {
      if (c.fracao == null || c.fracao >= canais.limite_atencao || c.enviadas < 20) continue;
      lista.push({
        id: `canal:${c.canal}`, severidade: 'atencao', tipo: 'Canal',
        titulo: `${c.nome}: entrega em ${pct(c.fracao)}`,
        texto: `O normal é acima de ${pct(canais.limite_atencao)}. Clientes podem não receber a mensagem da campanha ou o boleto.`,
        impacto: '', acao: 'Acionar o time do canal', em: agora,
      });
    }
    // Campanhas cadastradas com meta: abaixo da meta com o app normal é causa provável de negócio.
    for (const m of metas) {
      if (filtros.campanha && filtros.campanha !== m.etiqueta) continue;
      const a = await this.analisar({ ...filtros, campanha: m.etiqueta }, segundos);
      if (a.conversao == null || a.conversao >= m.meta) continue;
      const tecnica = a.veredito.tipo === 'tecnica';
      lista.push({
        id: `meta:${m.etiqueta}`, severidade: 'atencao', tipo: 'Campanha',
        titulo: `${m.nome}: ${br((m.meta - a.conversao) * 100, 1)} ponto(s) abaixo da meta`,
        texto: tecnica ? a.veredito.texto : `O app está normal nesta campanha. ${a.veredito.tipo === 'negocio' ? a.veredito.texto : 'A conversão está abaixo da meta definida pelo negócio.'}`,
        impacto: tecnica ? 'Causa provável: técnica' : 'Causa provável: oferta ou público', acao: tecnica ? 'Acionar o time técnico' : 'Revisar a oferta', em: agora,
      });
    }
    return lista.map((a) => ({ ...a, assumido: this.assumidos.get(a.id) }));
  }

  assumir(id: string, perfil: Perfil) {
    if (this.assumidos.size > 500) this.assumidos.clear();
    const r = { perfil, em: new Date().toISOString() };
    this.assumidos.set(id, r);
    return r;
  }

  // ---------- Chamado pré-preenchido (F9): nada é enviado para fora; o texto é copiado pela pessoa ----------
  chamado(analise: Analise, nomeJornada: string, periodoTexto: string, campanha: string | null) {
    const v = analise.veredito;
    const e = analise.etapas.find((x) => x.id === v.etapa);
    const impacto = analise.impacto;
    const campos = [
      ['Jornada', nomeJornada],
      ['Campanha', campanha ?? 'todas'],
      ['Etapa', v.etapa_nome ?? '—'],
      ['Período', periodoTexto],
      ['Sistema e versão afetados', v.segmentos_lentos.join(', ') || '—'],
      ['Veredito', `${v.titulo}${v.confianca ? ` (confiança ${v.confianca})` : ''}`],
      ['Impacto estimado', impacto ? `${impacto.desistencias_a_mais.toLocaleString('pt-BR')} desistências a mais, ${impacto.compras_perdidas.toLocaleString('pt-BR')} compras e ${reais(impacto.receita_perdida_brl)} em receita` : '—'],
    ];
    const titulo = v.tipo === 'tecnica'
      ? `${e?.nome ?? 'Tela'} lenta no ${v.segmentos_lentos.join(' e no ')}: ${pct((e?.desistencia_por_100 ?? 0) / 100)} desistem`
      : `${nomeJornada}: ${minusc(v.titulo)}`;
    const texto = [
      titulo, '',
      ...campos.map(([k, val]) => `${k}: ${val}`), '',
      'Evidências:', ...v.evidencias.map((x) => `- ${x}`), '',
      v.texto, '',
      'Gerado pela Torre de Controle a partir de dados agregados (sem dados de clientes).',
    ].join('\n');
    return { titulo, campos: campos.map(([k, val]) => ({ campo: k, valor: val })), evidencias: v.evidencias, texto };
  }
}

function vazio(tipo: Tipo, titulo: string, texto: string): Analise['veredito'] {
  return { tipo, titulo, confianca: null, texto, etapa: null, etapa_nome: null, segmentos_lentos: [], desde: null, evidencias: [] };
}
