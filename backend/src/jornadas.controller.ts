// Endpoints de leitura. Todos devolvem só agregados (nenhum evento, sessão ou trace individual).
import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { Papeis, ReqAutenticada } from './auth';
import { Catalogo, Indicador, Jornada } from './catalogo';
import { Fontes } from './fontes';
import { arred, Consultas } from './consultas';

const agora = () => Date.now() / 1000;

@Controller('api/jornadas')
export class JornadasController {
  constructor(
    private readonly catalogo: Catalogo,
    private readonly fontes: Fontes,
    private readonly consultas: Consultas,
  ) {}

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
    this.catalogo.periodo(q.periodo);
    const filtros = await this.catalogo.lerFiltros(j, q, ['periodo']);
    return this.consultas.funil(j, q.periodo, filtros);
  }

  @Get(':id/indicadores/:indicador')
  async indicador(@Param('id') id: string, @Param('indicador') ind: string, @Query() q: Record<string, unknown>) {
    const j = this.catalogo.jornada(id);
    this.catalogo.indicador(j, ind);
    this.catalogo.periodo(q.periodo);
    const filtros = await this.catalogo.lerFiltros(j, q, ['periodo']);
    return this.consultas.indicador(j, ind, q.periodo, filtros);
  }

  @Get(':id/alertas')
  async alertas(@Param('id') id: string, @Query() q: Record<string, unknown>) {
    const j = this.catalogo.jornada(id);
    const filtros = await this.catalogo.lerFiltros(j, q);
    return this.consultas.alertas(j, filtros);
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

export type { Jornada };
