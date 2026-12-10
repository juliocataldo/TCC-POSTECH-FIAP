// Clientes de Mimir, Loki e Tempo. Só o backend fala com eles; o front nunca.
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from './config';

// Rastro das consultas feitas dentro de um contexto (usado pela transparência técnica do assistente).
// O texto registrado é sempre o que o backend montou a partir do catálogo, nunca texto do modelo.
export interface RegistroConsulta {
  fonte: 'Mimir' | 'Loki' | 'Tempo';
  linguagem: 'PromQL' | 'LogQL' | 'TraceQL';
  tipo: 'instantânea' | 'intervalo';
  consulta: string;
  ms: number;
  series: number;
  pontos: number;
}
export const rastroConsultas = new AsyncLocalStorage<RegistroConsulta[]>();

function registrar(r: RegistroConsulta) {
  const lista = rastroConsultas.getStore();
  if (lista && lista.length < 60) lista.push({ ...r, consulta: r.consulta.slice(0, 2000) });
}

export type Amostra = { labels: Record<string, string>; valor: number | null };
export type Serie = { labels: Record<string, string>; pontos: [number, number | null][] };

const numero = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

@Injectable()
export class Fontes {
  private readonly log = new Logger('Fontes');

  private async post(url: string, form: Record<string, string>): Promise<any> {
    let resp: Response;
    try {
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form),
        signal: AbortSignal.timeout(config.timeoutConsultaMs),
      });
    } catch (e) {
      this.log.warn(`Fonte indisponível: ${new URL(url).host} (${(e as Error).name})`);
      throw new ServiceUnavailableException('Fonte de dados indisponível no momento.');
    }
    const corpo = await resp.json().catch(() => null);
    if (!resp.ok || !corpo || corpo.status === 'error') {
      // O detalhe vai só para o log do servidor (sem dados pessoais); o cliente recebe mensagem genérica.
      this.log.warn(`Consulta recusada por ${new URL(url).host}: ${resp.status} ${corpo?.errorType ?? ''}`);
      throw new ConsultaInvalida(corpo?.error ?? `HTTP ${resp.status}`);
    }
    return corpo;
  }

  // tempo: instante da avaliação (unix, s). Sem ele, agora. Usado para janelas fechadas de campanha.
  async promInstantaneo(consulta: string, tempo?: number): Promise<Amostra[]> {
    const inicio = Date.now();
    const r = await this.post(`${config.mimirUrl}/api/v1/query`, { query: consulta, ...(tempo ? { time: String(tempo) } : {}) });
    const saida: Amostra[] =
      r.data.resultType === 'scalar'
        ? [{ labels: {}, valor: numero(r.data.result[1]) }]
        : (r.data.result as any[]).map((s) => ({ labels: limparLabels(s.metric), valor: numero(s.value[1]) }));
    registrar({ fonte: 'Mimir', linguagem: 'PromQL', tipo: 'instantânea', consulta, ms: Date.now() - inicio, series: saida.length, pontos: saida.length });
    return saida;
  }

  async promIntervalo(consulta: string, inicio: number, fim: number, passoSeg: number): Promise<Serie[]> {
    const t0 = Date.now();
    const r = await this.post(`${config.mimirUrl}/api/v1/query_range`, {
      query: consulta,
      start: String(inicio),
      end: String(fim),
      step: String(passoSeg),
    });
    const series: Serie[] = (r.data.result as any[]).map((s) => ({
      labels: limparLabels(s.metric),
      pontos: (s.values as [number, string][]).map(([t, v]) => [t, numero(v)] as [number, number | null]),
    }));
    registrar({
      fonte: 'Mimir', linguagem: 'PromQL', tipo: 'intervalo', consulta, ms: Date.now() - t0,
      series: series.length, pontos: series.reduce((n, x) => n + x.pontos.length, 0),
    });
    return series;
  }

  async promValoresLabel(label: string, metrica: string): Promise<string[]> {
    const p = new URLSearchParams({ 'match[]': metrica, start: String(Math.floor(Date.now() / 1000 - 24 * 3600)) });
    const r = await this.get(`${config.mimirUrl}/api/v1/label/${encodeURIComponent(label)}/values?${p}`);
    return r.data as string[];
  }

  async promNomesMetricas(): Promise<string[]> {
    const r = await this.get(`${config.mimirUrl}/api/v1/label/__name__/values`);
    return r.data as string[];
  }

  private async get(url: string): Promise<any> {
    let resp: Response;
    try {
      resp = await fetch(url, { signal: AbortSignal.timeout(config.timeoutConsultaMs) });
    } catch {
      throw new ServiceUnavailableException('Fonte de dados indisponível no momento.');
    }
    const corpo = await resp.json().catch(() => null);
    if (!resp.ok || !corpo || corpo.status === 'error') throw new ServiceUnavailableException('Fonte de dados indisponível no momento.');
    return corpo;
  }

  async lokiInstantaneo(consulta: string): Promise<number | null> {
    const r = await this.post(`${config.lokiUrl}/loki/api/v1/query`, { query: consulta });
    const res = r.data?.result as any[];
    return res?.length ? numero(res[0].value[1]) : 0;
  }

  async tempoBusca(traceql: string, inicio: number, fim: number, limite = 200): Promise<any[]> {
    const params = new URLSearchParams({ q: traceql, start: String(Math.floor(inicio)), end: String(Math.floor(fim)), limit: String(limite), spss: '5' });
    let resp: Response;
    try {
      resp = await fetch(`${config.tempoUrl}/api/search?${params}`, { signal: AbortSignal.timeout(config.timeoutConsultaMs) });
    } catch {
      throw new ServiceUnavailableException('Fonte de dados indisponível no momento.');
    }
    if (!resp.ok) throw new ServiceUnavailableException('Fonte de dados indisponível no momento.');
    const corpo = await resp.json();
    return corpo.traces ?? [];
  }
}

export class ConsultaInvalida extends Error {}

// Remove labels internas que não interessam ao front.
function limparLabels(m: Record<string, string>): Record<string, string> {
  const { __name__, job, instance, service_name, deployment_environment_name, ...resto } = m ?? {};
  return resto;
}
