// Endpoints de leitura. Todos devolvem só agregados (nenhum evento, sessão ou trace individual).
import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { Papeis, ReqAutenticada } from './auth';
import { Catalogo, Indicador, Jornada } from './catalogo';
import { Fontes } from './fontes';

const agora = () => Date.now() / 1000;

@Controller('api/jornadas')
export class JornadasController {
  constructor(private readonly catalogo: Catalogo, private readonly fontes: Fontes) {}

  @Get()
  listar() {
    return this.catalogo.listar().map((j) => ({ id: j.id, nome: j.nome, descricao: j.descricao }));
  }

  @Get(':id')
  async detalhe(@Param('id') id: string, @Req() req: ReqAutenticada) {
    const j = this.catalogo.jornada(id);
    const filtros = await Promise.all(
      j.filtros.map(async (f) => ({ ...f, valores: await this.catalogo.valoresFiltro(j, f.id) })),
    );
    return {
      id: j.id,
      nome: j.nome,
      descricao: j.descricao,
      etapas: j.etapas,
      filtros,
      grafico_principal: j.grafico_principal,
      // O texto da consulta só aparece para o perfil técnico.
      indicadores: this.catalogo.indicadores(j).map((i) => publico(i, req.perfil === 'tecnico')),
    };
  }

  @Get(':id/funil')
  async funil(@Param('id') id: string, @Query() q: Record<string, unknown>) {
    const j = this.catalogo.jornada(id);
    const p = this.catalogo.periodo(q.periodo);
    const filtros = await this.catalogo.lerFiltros(j, q, ['periodo']);
    const janela = `${p.segundos}s`;
    const [clientes, desist, p95] = await Promise.all([
      this.fontes.promInstantaneo(this.catalogo.renderizar(j, j.funil.clientes, filtros, janela)),
      this.fontes.promInstantaneo(this.catalogo.renderizar(j, j.funil.desistencias, filtros, janela)),
      this.fontes.promInstantaneo(this.catalogo.renderizar(j, j.funil.abertura_p95, filtros, janela)),
    ]);
    const por = (lista: typeof clientes, etapa: string) => lista.find((a) => a.labels.etapa === etapa)?.valor ?? null;
    return {
      limite_abertura_segundos: j.funil.limite_abertura_segundos,
      etapas: j.etapas.map((e) => ({
        id: e.id,
        nome: e.nome,
        clientes: arred(por(clientes, e.id)),
        desistiram_esperando: arred(por(desist, e.id)),
        abertura_p95_segundos: arred(por(p95, e.id), 1),
      })),
    };
  }

  @Get(':id/indicadores/:indicador')
  async indicador(@Param('id') id: string, @Param('indicador') ind: string, @Query() q: Record<string, unknown>) {
    const j = this.catalogo.jornada(id);
    const i = this.catalogo.indicador(j, ind);
    const p = this.catalogo.periodo(q.periodo);
    const filtros = await this.catalogo.lerFiltros(j, q, ['periodo']);
    const fim = agora();
    const [valor, serie] = await Promise.all([
      this.fontes.promInstantaneo(this.catalogo.renderizar(j, i.consulta, filtros, `${p.segundos}s`)),
      this.fontes.promIntervalo(this.catalogo.renderizar(j, i.consulta, filtros, p.janela), fim - p.segundos, fim, p.passo),
    ]);
    return {
      id: i.id,
      nome: i.nome,
      formato: i.formato,
      bom_quando: i.bom_quando,
      valor: valor[0]?.valor ?? null,
      // Indicadores são agregados: só a primeira série é usada.
      serie: (serie[0]?.pontos ?? []).map(([t, v]) => [t, v]),
      janela_serie: p.janela,
    };
  }

  @Get(':id/alertas')
  async alertas(@Param('id') id: string, @Query() q: Record<string, unknown>) {
    const j = this.catalogo.jornada(id);
    const filtros = await this.catalogo.lerFiltros(j, q);
    const campanhas = await this.fontes.promInstantaneo(j.campanhas_no_ar);
    const ativos = [];
    for (const a of j.alertas) {
      const v = (await this.fontes.promInstantaneo(this.catalogo.renderizar(j, a.consulta, filtros, '5m')))[0]?.valor;
      if (v == null) continue;
      const disparou = a.operador === '>' ? v > a.limite : v < a.limite;
      if (!disparou) continue;
      let impacto: string | null = null;
      if (a.impacto) {
        const vi = (await this.fontes.promInstantaneo(this.catalogo.renderizar(j, a.impacto.consulta, filtros, '5m')))[0]?.valor;
        if (vi != null) impacto = a.impacto.mensagem.replace('{{valor}}', formatar(vi, a.impacto.formato));
      }
      ativos.push({ id: a.id, titulo: a.titulo, mensagem: a.mensagem.replace('{{valor}}', formatar(v, a.formato)), impacto });
    }
    return {
      avaliado_em: new Date().toISOString(),
      janela: '5 minutos',
      campanhas_no_ar: campanhas.map((c) => c.labels.campanha).filter(Boolean),
      alertas: ativos,
    };
  }

  @Get(':id/custo')
  async custo(@Param('id') id: string, @Query() q: Record<string, unknown>) {
    const j = this.catalogo.jornada(id);
    const p = this.catalogo.periodo(q.periodo);
    await this.catalogo.lerFiltros(j, q, ['periodo']);
    const r = (c: string) => this.fontes.promInstantaneo(c.replaceAll('{{periodo}}', `${p.segundos}s`)).then((a) => a[0]?.valor ?? 0);
    const [spans, logs, pontos, series] = await Promise.all([
      r(j.custo.consultas.spans), r(j.custo.consultas.logs), r(j.custo.consultas.pontos_metrica), r(j.custo.consultas.series_ativas),
    ]);
    const mes = (30 * 86400) / p.segundos;
    const preco = j.custo.precos_referencia_usd;
    const itens = [
      { sinal: 'Traces (spans)', volume_periodo: Math.round(spans), projecao_mes: Math.round(spans * mes), custo_mes_usd: (spans * mes / 1e6) * preco.por_milhao_spans },
      { sinal: 'Logs', volume_periodo: Math.round(logs), projecao_mes: Math.round(logs * mes), custo_mes_usd: (logs * mes / 1e6) * preco.por_milhao_logs },
      { sinal: 'Métricas (séries ativas)', volume_periodo: Math.round(series), projecao_mes: Math.round(series), custo_mes_usd: (series / 1000) * preco.por_mil_series_ativas_mes },
    ].map((i) => ({ ...i, custo_mes_usd: Math.round(i.custo_mes_usd * 100) / 100 }));
    return {
      observacao: j.custo.observacao,
      pontos_metrica_periodo: Math.round(pontos),
      itens,
      total_mes_usd: Math.round(itens.reduce((s, i) => s + i.custo_mes_usd, 0) * 100) / 100,
    };
  }

  @Papeis('tecnico')
  @Get(':id/diagnostico')
  async diagnostico(@Param('id') id: string, @Query() q: Record<string, unknown>) {
    const j = this.catalogo.jornada(id);
    const p = this.catalogo.periodo(q.periodo);
    await this.catalogo.lerFiltros(j, q, ['periodo']);
    const fim = agora();
    const traces = await this.fontes.tempoBusca(j.diagnostico.traceql, fim - p.segundos, fim);
    // Agrega por rota: quantidade de chamadas lentas e pior duração. Nenhum trace individual sai daqui.
    const rotas = new Map<string, { chamadas: number; pior_segundos: number }>();
    for (const t of traces) {
      for (const ss of t.spanSets ?? (t.spanSet ? [t.spanSet] : [])) {
        for (const s of ss.spans ?? []) {
          const rota = s.attributes?.find((a: any) => a.key === 'http.route')?.value?.stringValue ?? 'desconhecida';
          const dur = Number(s.durationNanos) / 1e9;
          const atual = rotas.get(rota) ?? { chamadas: 0, pior_segundos: 0 };
          rotas.set(rota, { chamadas: atual.chamadas + 1, pior_segundos: Math.max(atual.pior_segundos, dur) });
        }
      }
    }
    const logs: Record<string, number | null> = {};
    for (const [nome, consulta] of Object.entries(j.diagnostico.logs)) {
      logs[nome] = await this.fontes.lokiInstantaneo(consulta.replaceAll('{{periodo}}', `${p.segundos}s`));
    }
    return {
      chamadas_lentas_por_rota: [...rotas.entries()]
        .map(([rota, v]) => ({ rota, chamadas_amostradas: v.chamadas, pior_segundos: arred(v.pior_segundos, 1) }))
        .sort((a, b) => b.chamadas_amostradas - a.chamadas_amostradas),
      eventos_de_log: logs,
      observacao: 'Traces são amostrados (10% das sessões): use as contagens como proporção, não como total.',
    };
  }
}

function publico(i: Indicador, tecnico: boolean) {
  const { consulta, ...resto } = i;
  return tecnico ? i : resto;
}

function arred(v: number | null, casas = 0) {
  if (v == null) return null;
  const f = 10 ** casas;
  return Math.round(v * f) / f;
}

export function formatar(v: number, formato: string): string {
  if (formato === 'percentual') return `${(v * 100).toFixed(0)}%`;
  if (formato === 'segundos') return `${v.toFixed(0)} s`;
  return Math.round(v).toLocaleString('pt-BR');
}

export type { Jornada };
