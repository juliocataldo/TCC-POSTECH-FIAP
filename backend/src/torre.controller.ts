// Rotas da Torre de Controle. Leitura para os dois perfis; "assumir" um alerta é a única escrita e só
// guarda quem assumiu (perfil e horário). Período e filtros passam pela mesma validação do painel.
import { BadRequestException, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ReqAutenticada } from './auth';
import { Catalogo } from './catalogo';
import { Campanhas } from './campanhas';
import { Torre } from './torre';

const ID_ALERTA = /^[a-z]{3,10}:[a-z0-9_:\-.]{1,90}$/;
const NOMES_PERIODO: Record<string, string> = { '15m': 'últimos 15 minutos', '1h': 'última hora', '6h': 'últimas 6 horas', '24h': 'últimas 24 horas', '7d': 'últimos 7 dias' };

@Controller('api/torre')
export class TorreController {
  constructor(private readonly torre: Torre, private readonly catalogo: Catalogo, private readonly campanhas: Campanhas) {}

  private async entrada(q: Record<string, unknown>) {
    const j = this.torre.jornada();
    const p = this.catalogo.periodo(q.periodo);
    const filtros = await this.catalogo.lerFiltros(j, q, ['periodo']);
    return { j, p, filtros, periodoTexto: NOMES_PERIODO[String(q.periodo ?? '1h')] ?? 'última hora' };
  }

  @Get('config')
  config() {
    const c = this.torre.cfg;
    return {
      glossario: c.glossario,
      premissas: c.premissas,
      jornadas: c.jornadas.map((x) => ({ id: x.id, nome: x.nome })),
      limite_rastreamento: c.rastreamento.limite_atencao,
      limite_canais: c.canais.limite_atencao,
    };
  }

  @Get('visao-geral')
  async visaoGeral(@Query() q: Record<string, unknown>) {
    const { p, filtros } = await this.entrada(q);
    const analise = await this.torre.analisar(filtros, p.segundos);
    const [jornadas, canais, semCrash] = await Promise.all([
      this.torre.jornadas(filtros, p.segundos, analise),
      this.torre.canais(p.segundos),
      this.sessoesSemCrash(filtros, p.segundos),
    ]);
    const nomes = this.campanhas.nomes();
    const dadosTodos = filtros.campanha ? analise.dados : await this.torre.avisosDados(null, p.segundos);
    const alertas = await this.torre.alertas(filtros, p.segundos, { ...analise, dados: dadosTodos }, jornadas, canais, nomes, this.campanhas.metasAtivas());
    return {
      gerado_em: new Date().toISOString(),
      veredito: analise.veredito,
      impacto: analise.impacto,
      conversao: analise.conversao,
      conversao_normal: analise.conversao_normal,
      sessoes_sem_travamento: semCrash,
      jornadas,
      avisos_dados: dadosTodos.map((d) => ({ ...d, campanha_nome: nomes[d.campanha] ?? d.campanha })),
      alertas: alertas.slice(0, 5),
      alertas_abertos: { total: alertas.length, criticos: alertas.filter((a) => a.severidade === 'critico').length },
      campanhas_no_ar: await this.campanhasNoAr(nomes),
    };
  }

  @Get('saude')
  async saude(@Query() q: Record<string, unknown>) {
    const { p, filtros } = await this.entrada(q);
    const analise = await this.torre.analisar(filtros, p.segundos);
    const etapaDestaque = analise.veredito.etapa ?? this.torre.jornada().etapas[2]?.id ?? this.torre.jornada().etapas[0].id;
    const nomes = this.campanhas.nomes();
    const [linha, versoes, telas, rastreamento, canais, semCrash] = await Promise.all([
      this.torre.linhaDoTempo(filtros, p.segundos, etapaDestaque, nomes),
      this.torre.porVersao(filtros, p.segundos),
      this.torre.telas(filtros, p.segundos, analise),
      this.torre.rastreamento(p.segundos),
      this.torre.canais(p.segundos),
      this.sessoesSemCrash(filtros, p.segundos),
    ]);
    const comTempo = analise.etapas.filter((e) => e.abertura_p95 != null);
    return {
      veredito: analise.veredito,
      kpis: {
        tempo_abrir_pior: comTempo.length ? Math.max(...comTempo.map((e) => e.abertura_p95!)) : null,
        tempo_abrir_normal: analise.etapas.find((e) => e.id === etapaDestaque)?.abertura_p95_normal ?? null,
        erros_por_100: media(analise.etapas.map((e) => e.erros_por_100)),
        sessoes_sem_travamento: semCrash,
        desistencias: analise.etapas.reduce((n, e) => n + (e.desistiram ?? 0), 0),
      },
      linha_do_tempo: linha,
      por_versao: versoes,
      telas,
      rastreamento: {
        ...rastreamento,
        por_campanha: rastreamento.por_campanha
          .filter((x) => x.evento === 'desinstalacao' || (x.fracao ?? 1) < rastreamento.limite_atencao)
          .map((x) => ({ ...x, campanha_nome: nomes[x.campanha!] ?? x.campanha })),
      },
      canais,
    };
  }

  @Get('impacto')
  async impacto(@Query() q: Record<string, unknown>) {
    const { p, filtros, periodoTexto } = await this.entrada(q);
    const analise = await this.torre.analisar(filtros, p.segundos);
    const historico = await this.campanhas.historico();
    const falhas = historico
      .filter((h) => h.tipo === 'tecnica' || h.tipo === 'dado' || h.tipo === 'negocio')
      .sort((a, b) => (b.receita_perdida_brl ?? 0) - (a.receita_perdida_brl ?? 0));
    return {
      periodo: periodoTexto,
      etapas: analise.etapas,
      conversao: analise.conversao,
      conversao_normal: analise.conversao_normal,
      limite_abertura_segundos: analise.limite_abertura_segundos,
      veredito: analise.veredito,
      impacto: analise.impacto,
      premissas_observacao: this.torre.cfg.premissas.observacao,
      ranking: falhas.slice(0, 6),
      perdido_campanhas_brl: falhas.reduce((n, f) => n + (f.receita_perdida_brl ?? 0), 0),
      falhas_registradas: falhas.length,
    };
  }

  @Get('historico')
  async historico() {
    return { campanhas: await this.campanhas.historico() };
  }

  @Get('alertas')
  async alertas(@Query() q: Record<string, unknown>) {
    const { p, filtros } = await this.entrada(q);
    const analise = await this.torre.analisar(filtros, p.segundos);
    const [jornadas, canais] = await Promise.all([this.torre.jornadas(filtros, p.segundos, analise), this.torre.canais(p.segundos)]);
    const dados = filtros.campanha ? analise.dados : await this.torre.avisosDados(null, p.segundos);
    const nomes = this.campanhas.nomes();
    const cfg = this.torre.cfg;
    const j = this.torre.jornada();
    return {
      alertas: await this.torre.alertas(filtros, p.segundos, { ...analise, dados }, jornadas, canais, nomes, this.campanhas.metasAtivas()),
      // Regras em linguagem de negócio, tiradas do catálogo.
      regras: [
        `Tela da jornada ${cfg.fator_lento} vezes mais lenta que o limite (${j.funil.limite_abertura_segundos} s)`,
        'Desistência numa etapa 2 vezes acima do normal',
        'Erros de uma jornada 2 vezes acima do normal',
        `Evento de campanha abaixo de ${Math.round(cfg.rastreamento.limite_atencao * 100)}% do esperado`,
        `Entrega de e-mail, push ou SMS abaixo de ${Math.round(cfg.canais.limite_atencao * 100)}%`,
        'Conversão da campanha abaixo da meta cadastrada pelo negócio',
        ...j.alertas.map((a) => a.titulo),
      ],
    };
  }

  @Post('alertas/:id/assumir')
  @HttpCode(200)
  assumir(@Param('id') id: string, @Req() req: ReqAutenticada) {
    if (!ID_ALERTA.test(id)) throw new BadRequestException('Alerta inválido.');
    return this.torre.assumir(id, req.perfil!);
  }

  @Get('chamado')
  async chamado(@Query() q: Record<string, unknown>) {
    const { p, filtros, periodoTexto } = await this.entrada(q);
    const analise = await this.torre.analisar(filtros, p.segundos);
    const nomeJ = this.torre.cfg.jornadas.find((x) => x.id === this.torre.cfg.jornada_campanha)?.nome ?? 'Jornada da campanha';
    const nomes = this.campanhas.nomes();
    return this.torre.chamado(analise, nomeJ, periodoTexto, filtros.campanha ? nomes[filtros.campanha] ?? filtros.campanha : null);
  }

  private async sessoesSemCrash(filtros: Record<string, string>, segundos: number) {
    const ind = this.torre.jornada().indicadores.find((i) => i.id === 'sessoes_sem_crash');
    if (!ind) return null;
    return this.torre.valor(this.catalogo.renderizar(this.torre.jornada(), ind.consulta, filtros, `${segundos}s`));
  }

  private async campanhasNoAr(nomes: Record<string, string>) {
    const j = this.torre.jornada();
    const r = await this.torre.amostras(j.campanhas_no_ar);
    return r.map((a) => a.labels.campanha).filter(Boolean).map((c) => ({ etiqueta: c, nome: nomes[c] ?? c }));
  }
}

function media(v: (number | null)[]) {
  const x = v.filter((n): n is number => n != null);
  return x.length ? Math.round((x.reduce((a, b) => a + b, 0) / x.length) * 10) / 10 : null;
}
