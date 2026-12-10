// Clientes de Mimir, Loki e Tempo. Só o backend fala com eles; o front nunca.
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { config } from './config';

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

  async promInstantaneo(consulta: string): Promise<Amostra[]> {
    const r = await this.post(`${config.mimirUrl}/api/v1/query`, { query: consulta });
    if (r.data.resultType === 'scalar') return [{ labels: {}, valor: numero(r.data.result[1]) }];
    return (r.data.result as any[]).map((s) => ({ labels: limparLabels(s.metric), valor: numero(s.value[1]) }));
  }

  async promIntervalo(consulta: string, inicio: number, fim: number, passoSeg: number): Promise<Serie[]> {
    const r = await this.post(`${config.mimirUrl}/api/v1/query_range`, {
      query: consulta,
      start: String(inicio),
      end: String(fim),
      step: String(passoSeg),
    });
    return (r.data.result as any[]).map((s) => ({
      labels: limparLabels(s.metric),
      pontos: (s.values as [number, string][]).map(([t, v]) => [t, numero(v)]),
    }));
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
