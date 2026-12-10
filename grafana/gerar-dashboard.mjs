// Gera grafana/dashboards/jornada-campanha.json. Uso: node grafana/gerar-dashboard.mjs grafana/dashboards/jornada-campanha.json
import { writeFileSync } from 'node:fs';

const out = process.argv[2];
const MIMIR = { type: 'prometheus', uid: 'mimir' };
const LOKI = { type: 'loki', uid: 'loki' };
const TEMPO = { type: 'tempo', uid: 'tempo' };
const F = 'campanha=~"$campanha", os=~"$os", versao_app=~"$versao_app"';

const NOMES = {
  '1_abertura_app': '1. Abertura do app',
  '2_tela_oferta': '2. Tela de oferta (tela 1)',
  '3_tela_simulacao': '3. Tela de simulação (tela 2)',
  '4_cadastro': '4. Cadastro',
  '5_compra': '5. Compra concluída',
};
const mapEtapas = [{ type: 'value', options: Object.fromEntries(Object.entries(NOMES).map(([k, v], i) => [k, { text: v, index: i }])) }];
const renomearSeries = Object.entries(NOMES).map(([k, v]) => ({
  matcher: { id: 'byName', options: k },
  properties: [{ id: 'displayName', value: v }],
}));

let id = 1;
const p = (o) => ({ id: id++, ...o });
const prom = (expr, extra = {}) => ({ datasource: MIMIR, expr, refId: extra.refId ?? 'A', ...extra });

const row = (title, y, collapsed = false) => p({ type: 'row', title, collapsed, gridPos: { h: 1, w: 24, x: 0, y }, panels: [] });

const stat = (title, description, expr, gridPos, unit, extra = {}) =>
  p({
    type: 'stat',
    title,
    description,
    datasource: MIMIR,
    gridPos,
    targets: [prom(expr, { instant: true, range: false })],
    fieldConfig: { defaults: { unit, decimals: extra.decimals ?? 0, color: { mode: 'thresholds' }, thresholds: extra.thresholds ?? { mode: 'absolute', steps: [{ color: 'blue', value: null }] } }, overrides: [] },
    options: { reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false }, colorMode: 'value', graphMode: 'none', textMode: 'value', justifyMode: 'center' },
  });

const timeseries = (title, description, targets, gridPos, unit, extra = {}) =>
  p({
    type: 'timeseries',
    title,
    description,
    datasource: MIMIR,
    gridPos,
    targets,
    fieldConfig: {
      defaults: {
        unit,
        min: 0,
        decimals: extra.decimals,
        custom: { lineWidth: 2, fillOpacity: 10, showPoints: 'never', spanNulls: true, axisSoftMin: 0 },
      },
      overrides: extra.overrides ?? [],
    },
    options: { legend: { displayMode: 'list', placement: 'bottom', showLegend: true }, tooltip: { mode: 'multi', sort: 'desc' } },
  });

const panels = [
  p({
    type: 'text',
    title: '',
    gridPos: { h: 3, w: 24, x: 0, y: 0 },
    options: {
      mode: 'markdown',
      content:
        '**Jornada da campanha no app — painel de negócio.** Mostra onde os clientes desistem e se a causa é técnica (tempo de abertura de tela, crash). ' +
        '⚠️ **Dados 100% sintéticos** gerados em laboratório para reproduzir o caso da campanha (tela de ~40 s); não representam números reais da XPTO. ' +
        'As marcações verticais indicam as fases da simulação: antes, campanha + release 5.3.0, correção 5.3.1.',
    },
  }),
  stat('Clientes que abriram o app', 'Sessões que chegaram a exibir a primeira tela no período.', `sum(increase(app_jornada_etapa_total{etapa="1_abertura_app", ${F}}[$__range]))`, { h: 4, w: 5, x: 0, y: 3 }, 'short'),
  stat('Compras concluídas', 'Clientes que chegaram ao fim da jornada no período.', `sum(increase(app_jornada_etapa_total{etapa="5_compra", ${F}}[$__range]))`, { h: 4, w: 5, x: 5, y: 3 }, 'short'),
  stat(
    'Conversão da jornada',
    'Compras concluídas ÷ clientes que abriram o app.',
    `sum(increase(app_jornada_etapa_total{etapa="5_compra", ${F}}[$__range])) / sum(increase(app_jornada_etapa_total{etapa="1_abertura_app", ${F}}[$__range]))`,
    { h: 4, w: 5, x: 10, y: 3 },
    'percentunit',
    { decimals: 1 },
  ),
  stat(
    'Clientes que desistiram esperando a tela 2',
    'Clientes que saíram do app enquanto a tela de simulação ainda carregava. É perda com causa técnica, não de interesse.',
    `sum(increase(app_tela_abandono_total{etapa="3_tela_simulacao", ${F}}[$__range]))`,
    { h: 4, w: 5, x: 15, y: 3 },
    'short',
    { thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 50 }, { color: 'red', value: 200 }] } },
  ),
  stat(
    'Sessões sem crash',
    'Percentual de sessões que terminaram sem o app fechar sozinho.',
    `1 - sum(increase(app_crash_total{${F}}[$__range])) / sum(increase(app_sessao_inicio_total{${F}}[$__range]))`,
    { h: 4, w: 4, x: 20, y: 3 },
    'percentunit',
    { decimals: 2, thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 0.99 }, { color: 'green', value: 0.995 }] } },
  ),

  row('Prova retroativa: onde a campanha perdeu clientes', 7),
  timeseries(
    'Quantos clientes seguem da tela 1 para a tela 2 × quanto a tela 2 demora para abrir',
    'Linha azul (eixo esquerdo): % dos clientes que viram a tela de oferta e conseguiram ver a tela de simulação. Linha vermelha (eixo direito): tempo até a tela de simulação ficar utilizável para 95% dos clientes (TTFD p95). Quando a vermelha sobe, a azul despenca: a campanha não falhou por storytelling.',
    [
      prom(`sum(rate(app_jornada_etapa_total{etapa="3_tela_simulacao", ${F}}[2m])) / sum(rate(app_jornada_etapa_total{etapa="2_tela_oferta", ${F}}[2m]))`, { legendFormat: 'Clientes que seguem da tela 1 para a tela 2 (%)', refId: 'A' }),
      prom(`histogram_quantile(0.95, sum by (le) (rate(app_tela_ttfd_seconds_bucket{etapa="3_tela_simulacao", ${F}}[2m])))`, { legendFormat: 'Tempo de abertura da tela 2, p95 (s)', refId: 'B' }),
    ],
    { h: 11, w: 24, x: 0, y: 8 },
    'percentunit',
    {
      overrides: [
        { matcher: { id: 'byFrameRefID', options: 'A' }, properties: [{ id: 'color', value: { mode: 'fixed', fixedColor: 'blue' } }, { id: 'max', value: 1 }, { id: 'custom.axisLabel', value: 'Clientes que seguem' }] },
        {
          matcher: { id: 'byFrameRefID', options: 'B' },
          properties: [
            { id: 'unit', value: 's' },
            { id: 'decimals', value: 1 },
            { id: 'max', value: 60 },
            { id: 'custom.axisPlacement', value: 'right' },
            { id: 'custom.axisLabel', value: 'Tempo de abertura' },
            { id: 'color', value: { mode: 'fixed', fixedColor: 'red' } },
          ],
        },
      ],
    },
  ),
  p({
    type: 'table',
    title: 'Funil por tela no período: quem viu, quem desistiu esperando e quanto demorou',
    description: 'Cada linha é uma etapa da jornada. "Desistiram esperando" conta quem saiu enquanto a tela carregava.',
    datasource: MIMIR,
    gridPos: { h: 9, w: 14, x: 0, y: 19 },
    targets: [
      prom(`sum by (etapa) (increase(app_jornada_etapa_total{${F}}[$__range]))`, { instant: true, range: false, format: 'table', refId: 'A' }),
      prom(`sum by (etapa) (increase(app_tela_abandono_total{${F}}[$__range]))`, { instant: true, range: false, format: 'table', refId: 'B' }),
      prom(`histogram_quantile(0.95, sum by (etapa, le) (increase(app_tela_ttfd_seconds_bucket{${F}}[$__range])))`, { instant: true, range: false, format: 'table', refId: 'C' }),
    ],
    transformations: [
      { id: 'merge', options: {} },
      {
        id: 'organize',
        options: {
          excludeByName: { Time: true },
          indexByName: { etapa: 0, 'Value #A': 1, 'Value #B': 2, 'Value #C': 3 },
          renameByName: { etapa: 'Etapa', 'Value #A': 'Clientes que viram a tela', 'Value #B': 'Desistiram esperando a tela', 'Value #C': 'Tempo de abertura p95' },
        },
      },
      { id: 'sortBy', options: { sort: [{ field: 'Etapa' }] } },
    ],
    fieldConfig: {
      defaults: { decimals: 0, custom: { align: 'auto' } },
      overrides: [
        { matcher: { id: 'byName', options: 'Etapa' }, properties: [{ id: 'mappings', value: mapEtapas }, { id: 'custom.width', value: 260 }] },
        {
          matcher: { id: 'byName', options: 'Tempo de abertura p95' },
          properties: [
            { id: 'unit', value: 's' },
            { id: 'decimals', value: 1 },
            { id: 'custom.cellOptions', value: { type: 'color-background', mode: 'basic' } },
            { id: 'thresholds', value: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 3 }, { color: 'red', value: 10 }] } },
          ],
        },
        {
          matcher: { id: 'byName', options: 'Desistiram esperando a tela' },
          properties: [
            { id: 'custom.cellOptions', value: { type: 'color-text' } },
            { id: 'thresholds', value: { mode: 'absolute', steps: [{ color: 'text', value: null }, { color: 'red', value: 50 }] } },
          ],
        },
      ],
    },
    options: { showHeader: true, cellHeight: 'sm' },
  }),
  p({
    type: 'bargauge',
    title: 'Funil da jornada no período',
    description: 'Clientes que chegaram a cada etapa.',
    datasource: MIMIR,
    gridPos: { h: 9, w: 10, x: 14, y: 19 },
    targets: [prom(`sum by (etapa) (increase(app_jornada_etapa_total{${F}}[$__range]))`, { instant: true, range: false, legendFormat: '{{etapa}}' })],
    fieldConfig: { defaults: { decimals: 0, color: { mode: 'continuous-BlPu' }, min: 0 }, overrides: renomearSeries },
    options: { orientation: 'horizontal', displayMode: 'gradient', showUnfilled: true, valueMode: 'color', namePlacement: 'top', reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false } },
  }),
  timeseries(
    'Tempo de abertura da tela 2 por versão do app (p95)',
    'Separa o problema por versão: só a versão lançada junto com a campanha ficou lenta.',
    [prom(`histogram_quantile(0.95, sum by (versao_app, le) (rate(app_tela_ttfd_seconds_bucket{etapa="3_tela_simulacao", ${F}}[2m])))`, { legendFormat: 'versão {{versao_app}}' })],
    { h: 9, w: 12, x: 0, y: 28 },
    's',
    { decimals: 1 },
  ),
  timeseries(
    'Clientes perdidos por minuto esperando a tela 2, por origem',
    'Clientes que desistiram enquanto a tela de simulação carregava, por origem (campanha ou orgânico).',
    [prom(`sum by (campanha) (rate(app_tela_abandono_total{etapa="3_tela_simulacao", ${F}}[2m])) * 60`, { legendFormat: '{{campanha}}' })],
    { h: 9, w: 12, x: 12, y: 28 },
    'short',
    { decimals: 0 },
  ),

  row('Diagnóstico técnico (para o time de engenharia)', 37),
  p({
    type: 'table',
    title: 'Chamadas lentas no backend (> 10 s) — clique no trace para ver a causa',
    description: 'Traces amostrados. A tela 2 chama um endpoint novo cuja consulta ao banco faz varredura completa.',
    datasource: TEMPO,
    gridPos: { h: 10, w: 12, x: 0, y: 38 },
    targets: [{ datasource: TEMPO, queryType: 'traceql', query: '{resource.service.name="api-ofertas" && kind=server && duration > 10s}', limit: 20, tableType: 'traces', refId: 'A' }],
    fieldConfig: { defaults: {}, overrides: [] },
    options: { showHeader: true },
  }),
  p({
    type: 'logs',
    title: 'Crashes e alertas do app e do backend',
    datasource: LOKI,
    gridPos: { h: 10, w: 12, x: 12, y: 38 },
    targets: [{ datasource: LOKI, expr: '{service_name=~"app-mobile|api-ofertas"}', refId: 'A' }],
    options: { showTime: true, wrapLogMessage: true, sortOrder: 'Descending', enableLogDetails: true, dedupStrategy: 'none' },
  }),
  timeseries(
    'Crashes por versão e sistema',
    'Crashes a cada 5 minutos.',
    [prom(`sum by (versao_app, os) (increase(app_crash_total{${F}}[5m]))`, { legendFormat: '{{versao_app}} {{os}}' })],
    { h: 8, w: 24, x: 0, y: 48 },
    'short',
    { decimals: 0 },
  ),

  row('Custo da telemetria (secundário)', 56),
  timeseries(
    'Volume que entra no pipeline por tipo de sinal',
    'Itens por segundo aceitos pelo OpenTelemetry Collector. É a base do cartão de custo: o que entra é o que se paga (ingestão e armazenamento).',
    [
      prom('sum(rate(otelcol_receiver_accepted_spans_total[5m]))', { legendFormat: 'Spans (traces)/s', refId: 'A' }),
      prom('sum(rate(otelcol_receiver_accepted_log_records_total[5m]))', { legendFormat: 'Logs/s', refId: 'B' }),
      prom('sum(rate(otelcol_receiver_accepted_metric_points_total[5m]))', { legendFormat: 'Pontos de métrica/s', refId: 'C' }),
    ],
    { h: 8, w: 16, x: 0, y: 57 },
    'short',
    { decimals: 1 },
  ),
  stat(
    'Séries de métrica ativas da jornada',
    'Quantidade de séries temporais da jornada no Mimir. Cardinalidade é o principal motor de custo de métricas.',
    'count({__name__=~"app_.+"})',
    { h: 8, w: 8, x: 16, y: 57 },
    'short',
  ),
];

const variavel = (name, label) => ({
  type: 'query',
  name,
  label,
  datasource: MIMIR,
  definition: `label_values(app_jornada_etapa_total, ${name})`,
  query: { qryType: 1, query: `label_values(app_jornada_etapa_total, ${name})`, refId: 'v' },
  refresh: 2,
  includeAll: true,
  multi: true,
  allValue: '.*',
  current: { selected: true, text: ['All'], value: ['$__all'] },
  sort: 1,
});

const dashboard = {
  uid: 'jornada-campanha',
  title: 'Jornada da campanha — app mobile (dados sintéticos)',
  description: 'Prova retroativa: conversão por tela ao lado do tempo de abertura de cada tela.',
  tags: ['observabilidade-de-negocio', 'sintetico', 'fase-1'],
  timezone: 'browser',
  editable: true,
  graphTooltip: 1,
  schemaVersion: 39,
  version: 1,
  refresh: '30s',
  time: { from: 'now-30m', to: 'now' },
  templating: { list: [variavel('campanha', 'Origem'), variavel('os', 'Sistema'), variavel('versao_app', 'Versão do app')] },
  annotations: {
    list: [
      { builtIn: 1, datasource: { type: 'grafana', uid: '-- Grafana --' }, enable: true, hide: true, iconColor: 'rgba(0, 211, 255, 1)', name: 'Annotations & Alerts', type: 'dashboard' },
      { datasource: LOKI, enable: true, iconColor: 'purple', name: 'Fases da simulação', expr: '{service_name="gerador-sintetico"} |= "fase="', instant: false },
    ],
  },
  panels,
};

writeFileSync(out, JSON.stringify(dashboard, null, 2) + '\n');
console.log('ok', panels.length, 'painéis');
