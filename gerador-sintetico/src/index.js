// Gerador de telemetria SINTÉTICA de uma campanha em app mobile.
//
// Reproduz, com números inventados, o caso que motivou o trabalho: uma campanha
// "não converteu" porque a tela de simulação (tela 2) levava ~40 s para abrir,
// e os clientes desistiam entre a tela 1 e a tela 2.
//
// Não há dados reais nem dados pessoais aqui: nenhum ID de usuário, e-mail,
// IP ou device ID é gerado. Tudo é agregado por etapa, campanha, SO e versão.

import { context, trace, SpanKind, SpanStatusCode, SeverityNumber, diag, DiagConsoleLogger, DiagLogLevel } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader, AggregationType } from '@opentelemetry/sdk-metrics';
import { TracerProvider, BatchSpanProcessor } from '@opentelemetry/sdk-trace';
import { LoggerProvider, BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';

import { fasePara, CENARIO, CAMPANHAS } from './cenario.js';
import { lognormal, sortear, escolher, poisson } from './aleatorio.js';

diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.WARN);

// ---------- Configuração (somente variáveis de ambiente, sem segredos) ----------
const numero = (nome, padrao, min, max) => {
  const v = Number(process.env[nome] ?? padrao);
  if (!Number.isFinite(v) || v < min || v > max) {
    throw new Error(`${nome} inválido: use um número entre ${min} e ${max}`);
  }
  return v;
};
const ENDPOINT = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://localhost:4318').replace(/\/$/, '');
const SESSOES_POR_SEGUNDO = numero('SESSOES_POR_SEGUNDO', 6, 0.1, 200);
const CICLO_MINUTOS = numero('CICLO_MINUTOS', 40, 3, 24 * 60);
const TRACE_AMOSTRAGEM = numero('TRACE_AMOSTRAGEM', 0.1, 0, 1);

// ---------- Providers OpenTelemetry (um recurso por "serviço" simulado) ----------
const recursoBase = {
  'deployment.environment.name': 'laboratorio-sintetico',
  'telemetria.sintetica': true,
};
const recurso = (servico, versao) =>
  resourceFromAttributes({ ...recursoBase, 'service.name': servico, 'service.version': versao });

const criarTracer = (servico, versao) =>
  new TracerProvider({
    resource: recurso(servico, versao),
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${ENDPOINT}/v1/traces` }) })],
  });
const criarLogger = (servico, versao) =>
  new LoggerProvider({
    resource: recurso(servico, versao),
    processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url: `${ENDPOINT}/v1/logs` }) })],
  });

const tpApp = criarTracer('app-mobile', 'multi');
const tpApi = criarTracer('api-ofertas', '2.8.0');
const lpApp = criarLogger('app-mobile', 'multi');
const lpApi = criarLogger('api-ofertas', '2.8.0');
const lpGerador = criarLogger('gerador-sintetico', '0.1.0');

const BUCKETS_SEGUNDOS = [0.5, 1, 1.5, 2, 3, 5, 8, 13, 20, 30, 45, 60, 90];
const mp = new MeterProvider({
  resource: recurso('app-mobile', 'multi'),
  readers: [
    new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: `${ENDPOINT}/v1/metrics` }),
      exportIntervalMillis: 10_000,
    }),
  ],
  views: [
    {
      instrumentName: 'app.tela.ttfd',
      aggregation: { type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM, options: { boundaries: BUCKETS_SEGUNDOS } },
    },
  ],
});

const tracerApp = tpApp.getTracer('jornada-campanha');
const tracerApi = tpApi.getTracer('api-ofertas');
const logApp = lpApp.getLogger('jornada-campanha');
const logApi = lpApi.getLogger('api-ofertas');
const logGerador = lpGerador.getLogger('gerador');

const meter = mp.getMeter('jornada-campanha');
const mSessao = meter.createCounter('app.sessao.inicio', { description: 'Sessões iniciadas no app', unit: '{sessao}' });
const mEtapa = meter.createCounter('app.jornada.etapa', {
  description: 'Clientes que chegaram a cada etapa da jornada (tela exibida por completo)',
  unit: '{cliente}',
});
const mAbandono = meter.createCounter('app.tela.abandono', {
  description: 'Clientes que desistiram enquanto a tela ainda carregava',
  unit: '{cliente}',
});
const mCrash = meter.createCounter('app.crash', { description: 'Crashes do app por etapa', unit: '{crash}' });
const mTtfd = meter.createHistogram('app.tela.ttfd', {
  description: 'Time to full display: tempo até a tela ficar utilizável',
  unit: 's',
});
const mErro = meter.createCounter('app.requisicao.erro', { description: 'Erros de requisição vistos pelo app por etapa', unit: '{erro}' });
// Saúde do rastreamento (F11): o que o backend registrou (referência) contra o que chegou pela ferramenta de analytics.
const mRastEsperado = meter.createCounter('app.rastreamento.esperado', { description: 'Eventos de campanha registrados na origem (referência)', unit: '{evento}' });
const mRastRecebido = meter.createCounter('app.rastreamento.recebido', { description: 'Eventos de campanha que chegaram à ferramenta de analytics', unit: '{evento}' });
// Saúde dos canais de disparo (F17).
const mCanalEnviado = meter.createCounter('app.canal.enviado', { description: 'Mensagens enviadas por canal', unit: '{mensagem}' });
const mCanalEntregue = meter.createCounter('app.canal.entregue', { description: 'Mensagens entregues por canal', unit: '{mensagem}' });

// ---------- Simulação de uma sessão ----------
const ETAPAS = CENARIO.etapas;

function sortearCampanha(fase) {
  let r = Math.random();
  for (const c of fase.campanhas) {
    if (r < c.fracao) return c.id;
    r -= c.fracao;
  }
  return 'organico';
}

function simularSessao(fase) {
  const campanha = sortearCampanha(fase);
  const extra = CAMPANHAS[campanha] ?? {};
  const os = sortear(fase.fracaoAndroid ?? CENARIO.fracaoAndroid) ? 'android' : 'ios';
  const versaoApp = escolher(fase.versoes[os]);
  const attrsBase = { campanha, os, versao_app: versaoApp };
  const comTrace = sortear(TRACE_AMOSTRAGEM);

  mSessao.add(1, attrsBase);

  // Monta a linha do tempo da sessão; os spans são criados no fim, com tempos explícitos.
  const passos = [];
  let t = 0;
  for (let i = 0; i < ETAPAS.length; i++) {
    const etapa = ETAPAS[i];
    // Intenção de seguir para a etapa (independe de técnica: interesse do cliente).
    if (i > 0 && !sortear(extra.intencao?.[etapa.id] ?? etapa.intencao)) break;

    // Só a versão Android publicada com o endpoint novo fica lenta: o iOS segue normal.
    const lenta = etapa.id === CENARIO.etapaProblema && os === 'android' && fase.versoesLentas.includes(versaoApp);
    const mediana = lenta ? CENARIO.ttfdLentoMediana : etapa.ttfdMediana;
    const ttfd = Math.min(lognormal(mediana, lenta ? 0.18 : 0.3), 120);
    const attrs = { ...attrsBase, jornada: CENARIO.jornada, etapa: etapa.id };
    if (sortear(lenta ? 0.012 : 0.004)) mErro.add(1, attrs);

    // Paciência do cliente: exponencial com média de N segundos.
    const paciencia = -Math.log(1 - Math.random()) * CENARIO.pacienciaMediaSegundos;
    const crash = sortear(etapa.crash * (lenta ? 4 : 1));

    if (crash) {
      const instante = Math.random() * ttfd;
      mCrash.add(1, attrs);
      passos.push({ etapa, lenta, ttfd, inicio: t, duracao: instante, resultado: 'crash' });
      break;
    }
    if (i > 0 && paciencia < ttfd) {
      mAbandono.add(1, attrs);
      passos.push({ etapa, lenta, ttfd, inicio: t, duracao: paciencia, resultado: 'abandono' });
      break;
    }
    mTtfd.record(ttfd, attrs);
    mEtapa.add(1, attrs);
    passos.push({ etapa, lenta, ttfd, inicio: t, duracao: ttfd, resultado: 'exibida' });
    t += ttfd + lognormal(etapa.tempoNaTela, 0.5);
  }

  if (comTrace || passos.some((p) => p.resultado === 'crash')) emitirTraceELogs(attrsBase, passos, comTrace);

  // Eventos de rastreamento da campanha: referência contra o que chegou à ferramenta de analytics.
  const comprou = passos.some((p) => p.etapa.id === '5_compra' && p.resultado === 'exibida');
  const eventos = [];
  if (campanha !== 'organico') eventos.push('origem_clique');
  if (sortear(CENARIO.rastreamento.instalacao)) eventos.push('instalacao');
  if (sortear(extra.desinstalacao ?? CENARIO.rastreamento.desinstalacao)) eventos.push('desinstalacao');
  if (comprou) eventos.push('compra');
  for (const evento of eventos) {
    const a = { campanha, evento };
    mRastEsperado.add(1, a);
    if (sortear(extra.rastreamentoRecebido?.[evento] ?? 0.99)) mRastRecebido.add(1, a);
  }

  simularJornadasCurtas(fase, attrsBase);
  simularCanais(fase, campanha);
}

// Login, cadastro e pagamento: jornadas curtas, só início, sucesso e erros (visão geral, F1).
function simularJornadasCurtas(fase, attrsBase) {
  for (const j of CENARIO.jornadasCurtas) {
    if (!sortear(j.porSessao)) continue;
    const ajuste = fase[j.id === 'login' ? 'login' : j.id] ?? {};
    const base = { ...attrsBase, jornada: j.id };
    mEtapa.add(1, { ...base, etapa: j.inicio });
    mTtfd.record(Math.min(lognormal(1.3, 0.3), 60), { ...base, etapa: j.inicio });
    if (sortear(ajuste.erro ?? j.erro)) mErro.add(1, { ...base, etapa: j.inicio });
    if (sortear(ajuste.sucesso ?? j.sucesso)) {
      mEtapa.add(1, { ...base, etapa: j.fim });
      mTtfd.record(Math.min(lognormal(1.1, 0.3), 60), { ...base, etapa: j.fim });
    }
  }
}

// Mensagens de e-mail, push e SMS. A campanha é atribuída ao canal dela; o resto é transacional (orgânico).
function simularCanais(fase, campanha) {
  for (const [canal, c] of Object.entries(CENARIO.canais)) {
    if (!sortear(c.porSessao)) continue;
    const origem = CAMPANHAS[campanha]?.canal === canal ? campanha : 'organico';
    const a = { canal, campanha: origem };
    mCanalEnviado.add(1, a);
    if (sortear(fase.canais?.[canal] ?? c.entrega)) mCanalEntregue.add(1, a);
  }
}

function emitirTraceELogs(attrsBase, passos, comTrace) {
  const ultimo = passos[passos.length - 1];
  const totalMs = (ultimo.inicio + ultimo.duracao) * 1000;
  const inicioSessao = Date.now() - totalMs;
  const ms = (s) => inicioSessao + s * 1000;

  let ctxSessao = context.active();
  let sessao;
  if (comTrace) {
    sessao = tracerApp.startSpan('sessao jornada-campanha', {
      startTime: inicioSessao,
      kind: SpanKind.INTERNAL,
      attributes: { ...attrsBase, 'app.jornada': CENARIO.jornada },
    });
    ctxSessao = trace.setSpan(context.active(), sessao);
  }

  for (const p of passos) {
    const attrs = { ...attrsBase, etapa: p.etapa.id, 'app.tela.resultado': p.resultado };
    let ctxTela = ctxSessao;
    let tela;
    if (comTrace) {
      tela = tracerApp.startSpan(`tela ${p.etapa.id}`, { startTime: ms(p.inicio), attributes: attrs }, ctxSessao);
      ctxTela = trace.setSpan(ctxSessao, tela);
      emitirChamadaApi(p, ctxTela, ms);
    }
    if (p.resultado === 'crash') {
      logApp.emit({
        timestamp: ms(p.inicio + p.duracao),
        severityNumber: SeverityNumber.ERROR,
        severityText: 'ERROR',
        body: `Crash do app na etapa ${p.etapa.id}`,
        attributes: { ...attrs, 'exception.type': escolher(['ANR', 'OutOfMemoryError', 'NullPointerException']) },
        context: ctxTela,
      });
      tela?.setStatus({ code: SpanStatusCode.ERROR, message: 'crash' });
    }
    tela?.end(ms(p.inicio + p.duracao));
  }
  sessao?.end(ms(ultimo.inicio + ultimo.duracao));
}

// Chamada do app para o backend durante a carga da tela. Na versão com problema,
// a tela de simulação chama um endpoint novo cuja consulta faz varredura completa.
function emitirChamadaApi(p, ctxTela, ms) {
  const rota = p.etapa.rota;
  if (!rota) return;
  const inicio = p.inicio + 0.15;
  // O backend segue processando mesmo depois que o cliente desiste: a duração vem do TTFD real.
  const duracaoApi = Math.max(p.etapa.ttfdMediana * 0.4, (p.lenta ? p.ttfd : Math.min(p.ttfd, 2)) - 0.3);
  const fimApi = inicio + duracaoApi;
  const cliente = tracerApp.startSpan(
    `GET ${p.lenta ? rota.lenta : rota.normal}`,
    { startTime: ms(inicio), kind: SpanKind.CLIENT, attributes: { 'http.request.method': 'GET', 'url.template': p.lenta ? rota.lenta : rota.normal } },
    ctxTela,
  );
  const ctxCliente = trace.setSpan(ctxTela, cliente);
  const servidor = tracerApi.startSpan(
    `GET ${p.lenta ? rota.lenta : rota.normal}`,
    { startTime: ms(inicio + 0.05), kind: SpanKind.SERVER, attributes: { 'http.request.method': 'GET', 'http.route': p.lenta ? rota.lenta : rota.normal, 'http.response.status_code': 200 } },
    ctxCliente,
  );
  const ctxServidor = trace.setSpan(ctxCliente, servidor);
  const duracaoDb = p.lenta ? duracaoApi - 0.4 : duracaoApi * 0.3;
  const db = tracerApi.startSpan(
    p.lenta ? 'SELECT ofertas_simulacao (sem índice)' : 'SELECT ofertas_cache',
    {
      startTime: ms(inicio + 0.2),
      kind: SpanKind.CLIENT,
      attributes: { 'db.system.name': 'postgresql', 'db.operation.name': 'SELECT', 'db.collection.name': p.lenta ? 'ofertas_simulacao' : 'ofertas_cache' },
    },
    ctxServidor,
  );
  db.end(ms(inicio + 0.2 + duracaoDb));
  if (p.lenta && sortear(0.3)) {
    logApi.emit({
      timestamp: ms(inicio + 0.2 + duracaoDb),
      severityNumber: SeverityNumber.WARN,
      severityText: 'WARN',
      body: `Consulta lenta em ofertas_simulacao: ${duracaoDb.toFixed(1)}s (full scan)`,
      attributes: { 'http.route': rota.lenta, 'db.collection.name': 'ofertas_simulacao' },
      context: ctxServidor,
    });
  }
  servidor.end(ms(fimApi - 0.05));
  // Se o cliente desistiu, o app cancela a chamada; o servidor continua.
  cliente.end(ms(Math.min(fimApi, p.inicio + p.duracao)));
}

// ---------- Laço principal ----------
let faseAtual = null;
const inicio = Date.now();

function tick() {
  const fase = fasePara(Date.now() - inicio, CICLO_MINUTOS);
  if (fase.id !== faseAtual) {
    faseAtual = fase.id;
    const msg = `fase=${fase.id}: ${fase.descricao}`;
    console.log(new Date().toISOString(), msg);
    logGerador.emit({ severityNumber: SeverityNumber.INFO, severityText: 'INFO', body: msg, attributes: { fase: fase.id } });
  }
  const n = poisson(SESSOES_POR_SEGUNDO * fase.multiplicadorTrafego);
  for (let i = 0; i < n; i++) simularSessao(fase);
}

const timer = setInterval(tick, 1000);
console.log(`Gerador sintético enviando OTLP para ${ENDPOINT} (${SESSOES_POR_SEGUNDO} sessões/s, ciclo de ${CICLO_MINUTOS} min)`);

async function encerrar(sinal) {
  console.log(`Recebido ${sinal}, enviando o que falta e encerrando...`);
  clearInterval(timer);
  await Promise.allSettled([tpApp, tpApi, lpApp, lpApi, lpGerador, mp].map((p) => p.shutdown()));
  process.exit(0);
}
process.on('SIGTERM', () => encerrar('SIGTERM'));
process.on('SIGINT', () => encerrar('SIGINT'));
