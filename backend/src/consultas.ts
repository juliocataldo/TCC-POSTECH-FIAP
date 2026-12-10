// Consultas agregadas sobre o catálogo. Usadas pela API do painel e pelas ferramentas MCP do
// assistente, para que as duas portas de entrada passem pela mesma validação.
import { Injectable } from '@nestjs/common';
import { Catalogo, Formato, Jornada } from './catalogo';
import { Fontes } from './fontes';

const agora = () => Date.now() / 1000;

@Injectable()
export class Consultas {
  constructor(private readonly catalogo: Catalogo, private readonly fontes: Fontes) {}

  async funil(j: Jornada, periodo: unknown, filtros: Record<string, string>) {
    const p = this.catalogo.periodo(periodo);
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

  async indicador(j: Jornada, indicadorId: string, periodo: unknown, filtros: Record<string, string>) {
    const i = this.catalogo.indicador(j, indicadorId);
    const p = this.catalogo.periodo(periodo);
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
      serie: (serie[0]?.pontos ?? []).map(([t, v]) => [t, v] as [number, number | null]),
      janela_serie: p.janela,
    };
  }

  async alertas(j: Jornada, filtros: Record<string, string>) {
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
}

export function arred(v: number | null, casas = 0) {
  if (v == null) return null;
  const f = 10 ** casas;
  return Math.round(v * f) / f;
}

export function formatar(v: number, formato: Formato | string): string {
  if (formato === 'percentual') return `${(v * 100).toFixed(0)}%`;
  if (formato === 'segundos') return `${v.toFixed(0)} s`;
  return Math.round(v).toLocaleString('pt-BR');
}
