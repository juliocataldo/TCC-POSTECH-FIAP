// Torre de Controle de Marketing (Proposta v2.1). Fala só com o backend (mesma origem).
// Sem innerHTML com dados: todo texto vindo da API entra via textContent, para não abrir brecha de XSS.
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const el = (tag, attrs = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'class') e.className = v;
    // Largura via CSSOM: a CSP bloqueia o atributo style inline.
    else if (k === 'largura') e.style.width = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const f of filhos) if (f != null && f !== false) e.append(f);
  return e;
};
const svg = (tag, attrs = {}) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

const estado = {
  perfil: null, jornada: null, detalhe: null, escolhidos: [], filtros: {}, timer: null, conversa: null,
  pagina: 'visao', glossario: {}, nomesCampanhas: {}, campanhas: [], editando: null, tipoAlerta: '',
};

async function api(caminho, opcoes = {}) {
  const resp = await fetch(caminho, {
    credentials: 'same-origin',
    headers: opcoes.body ? { 'content-type': 'application/json' } : {},
    ...opcoes,
  });
  if (resp.status === 401) { mostrarLogin(); throw new Error('Sessão expirada.'); }
  if (resp.status === 204) return null;
  const corpo = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(corpo.erro || `Erro ${resp.status}`);
  return corpo;
}

// ---------- Formatação (pt-BR) ----------
const num = (v, casas = 0) => (v == null || Number.isNaN(v) ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: casas }));
const pct = (v, casas = 1) => (v == null ? '—' : `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: casas })}%`);
const seg = (v) => (v == null ? '—' : `${num(v, 1)} s`);
const reais = (v) => (v == null ? '—' : v >= 1e6 ? `R$ ${num(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${num(v / 1e3, 0)} mil` : `R$ ${num(v, 0)}`);
const fmt = (v, formato) => (formato === 'percentual' ? pct(v) : formato === 'segundos' ? seg(v) : num(v));
const hora = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h');
const dataHora = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const dataCurta = (iso) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? hora(iso) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
};
const STATUS = { critico: 'Crítico', atencao: 'Atenção', normal: 'Normal', sem_dados: 'Sem dados' };
const CAUSA = { tecnica: ['Técnica', 'critico'], dado: ['Dado', 'atencao'], negocio: ['Negócio', 'info'], sem_desvio: ['Sem desvio', 'normal'], sem_dados: ['Sem dados', ''] };
const chipStatus = (s) => el('span', { class: `chip ${s}`, text: STATUS[s] ?? s });
const chipCausa = (t) => el('span', { class: `chip ${CAUSA[t]?.[1] ?? ''}`, text: CAUSA[t]?.[0] ?? t });
const termo = (id, texto) => el('span', { class: 'termo', tabindex: '0', 'data-termo': id, 'data-dica': estado.glossario[id] ?? null, text: texto });
const kpi = (rotulo, valor, rodape, classe = '') =>
  el('div', { class: 'card' }, typeof rotulo === 'string' ? el('span', { class: 'lbl', text: rotulo }) : el('span', { class: 'lbl' }, rotulo),
    el('div', { class: 'kpi-valor', text: valor }), rodape ? el('div', { class: `kpi-rodape sub ${classe}`, text: rodape }) : null);
const nomeCampanha = (etq) => estado.nomesCampanhas[etq] ?? etq;

const consultaFiltros = () => {
  const p = new URLSearchParams({ periodo: $('#periodo').value });
  for (const [k, v] of Object.entries(estado.filtros)) if (v) p.set(k, v);
  return p;
};
const nomePeriodo = () => $('#periodo').selectedOptions[0].textContent.toLowerCase();

// ---------- Sessão ----------
function mostrarLogin() {
  clearInterval(estado.timer);
  $('#tela-app').hidden = true;
  // Ao sair, nada da conversa anterior fica na tela para o próximo perfil.
  estado.conversa = null;
  $('#boas-vindas').hidden = false;
  $('#conversa').replaceChildren($('#boas-vindas'));
  $('#lista-chats').replaceChildren();
  $('#chat').hidden = true;
  $('#tela-login').hidden = false;
}

$('#form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  $('#erro-login').hidden = true;
  try {
    await api('/api/sessao', { method: 'POST', body: JSON.stringify({ perfil: f.get('perfil'), chave: f.get('chave') }) });
    ev.target.reset();
    await iniciar();
  } catch (e) {
    $('#erro-login').textContent = e.message;
    $('#erro-login').hidden = false;
  }
});

$('#sair').addEventListener('click', async () => {
  await api('/api/sessao', { method: 'DELETE' }).catch(() => {});
  estado.perfil = null;
  mostrarLogin();
});

async function iniciar() {
  try {
    estado.perfil = (await api('/api/sessao')).perfil;
  } catch { return mostrarLogin(); }
  $('#tela-login').hidden = true;
  const tecnico = estado.perfil === 'tecnico';
  $('#avatar').textContent = tecnico ? 'TE' : 'NE';
  $('#avatar').title = tecnico ? 'Perfil técnico' : 'Perfil negócio';
  const [jornadas, cfg] = await Promise.all([api('/api/jornadas'), api('/api/torre/config')]);
  estado.glossario = cfg.glossario;
  estado.jornada = cfg.jornadas[0]?.id ?? jornadas[0].id;
  await Promise.all([carregarDetalhe(), carregarNomesCampanhas()]);
  $('#tela-app').hidden = false;
  $('#area-tecnica').hidden = !tecnico;
  if (tecnico) carregarMetricasDisponiveis();
  aplicarGlossario();
  carregarAssistente();
  carregarChats();
  abrirPagina(location.hash.slice(1) || 'visao');
  clearInterval(estado.timer);
  estado.timer = setInterval(() => atualizar(), 30_000);
}

async function carregarNomesCampanhas() {
  const r = await api(`/api/campanhas?jornada=${encodeURIComponent(estado.jornada)}`).catch(() => ({ campanhas: [] }));
  estado.campanhas = r.campanhas;
  estado.canais = r.canais;
  estado.nomesCampanhas = {};
  for (const c of [...r.campanhas].reverse()) estado.nomesCampanhas[c.etiqueta] = c.nome;
}

async function carregarDetalhe() {
  const d = await api(`/api/jornadas/${encodeURIComponent(estado.jornada)}`);
  estado.detalhe = d;
  const area = $('#filtros');
  area.replaceChildren();
  for (const f of d.filtros) {
    const sel = el('select', { 'data-filtro': f.id }, el('option', { value: '', text: f.id === 'campanha' ? 'Todas as campanhas' : 'Todos' }));
    for (const v of f.valores) sel.append(el('option', { value: v, text: f.id === 'campanha' ? nomeCampanha(v) : v }));
    sel.value = estado.filtros[f.id] ?? '';
    sel.addEventListener('change', () => { estado.filtros[f.id] = sel.value; atualizar(); });
    area.append(el('label', {}, f.nome, sel));
  }
  estado.escolhidos = (await api(`/api/preferencias/${encodeURIComponent(estado.jornada)}`)).indicadores;
  montarEscolha();
}

function aplicarGlossario(raiz = document) {
  for (const t of raiz.querySelectorAll('.termo[data-termo]')) {
    const dica = estado.glossario[t.dataset.termo];
    if (dica) { t.dataset.dica = dica; t.tabIndex = 0; }
  }
}

$('#periodo').addEventListener('change', () => atualizar());

// ---------- Navegação ----------
const TITULOS = { visao: 'Visão geral', saude: 'Saúde do app', impacto: 'Impacto em vendas', historico: 'Histórico de campanhas', alertas: 'Central de alertas', custos: 'Custos' };
function abrirPagina(p) {
  if (!TITULOS[p]) p = 'visao';
  estado.pagina = p;
  for (const b of $$('.menu .nav[data-pagina]')) b.classList.toggle('ativa', b.dataset.pagina === p);
  for (const s of $$('.pagina')) s.hidden = s.dataset.pagina !== p;
  $('#trilha-pagina').textContent = TITULOS[p];
  history.replaceState(null, '', `#${p}`);
  window.scrollTo({ top: 0 });
  atualizar();
}
for (const b of $$('.menu .nav[data-pagina]')) b.addEventListener('click', () => abrirPagina(b.dataset.pagina));
document.addEventListener('click', (ev) => {
  const ir = ev.target.closest('[data-ir]');
  if (ir) abrirPagina(ir.dataset.ir);
});
$('#sino').addEventListener('click', () => abrirPagina('alertas'));
$('#selo-dados').addEventListener('click', () => { abrirPagina('saude'); setTimeout(() => $('#rastreamento').scrollIntoView({ behavior: 'smooth' }), 400); });
$('#recolher-menu').addEventListener('click', () => {
  $('#tela-app').classList.toggle('recolhido');
  localStorage.setItem('menu', $('#tela-app').classList.contains('recolhido') ? 'recolhido' : 'aberto');
});
if (localStorage.getItem('menu') === 'recolhido') $('#tela-app').classList.add('recolhido');

// Preferências de interface (sem dado sensível) ficam no localStorage do navegador.
function aplicarTema(tema) {
  document.documentElement.dataset.tema = tema;
  localStorage.setItem('tema', tema);
  $('#rotulo-tema').textContent = tema === 'escuro' ? 'Modo claro' : 'Modo escuro';
}
aplicarTema(localStorage.getItem('tema') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro'));
$('#alternar-tema').addEventListener('click', () => aplicarTema(document.documentElement.dataset.tema === 'escuro' ? 'claro' : 'escuro'));

// ---------- Atualização ----------
let atualizando = null;
async function atualizar() {
  if (atualizando) return atualizando;
  const pagina = estado.pagina;
  const tarefas = {
    visao: [atualizarVisao(), atualizarCartoes()],
    saude: [atualizarSaude(), ...(estado.perfil === 'tecnico' ? [atualizarDiagnostico(), listarCadastrados()] : [])],
    impacto: [atualizarImpacto()],
    historico: [atualizarHistorico(), carregarCampanhas()],
    alertas: [atualizarAlertas()],
    custos: [atualizarCusto()],
  }[pagina] ?? [];
  if (pagina !== 'visao') tarefas.push(atualizarCabecalho());
  atualizando = Promise.allSettled(tarefas).then((rs) => {
    for (const r of rs) if (r.status === 'rejected') console.warn(r.reason?.message ?? r.reason);
    $('#atualizado').textContent = `Atualizado às ${hora(new Date().toISOString())} · atualiza a cada 30 s`;
    atualizando = null;
  });
  return atualizando;
}

// Topo: campanha no ar, selo de dados e contador de alertas (vem da visão geral).
function preencherCabecalho(r) {
  const noAr = r.campanhas_no_ar.map((c) => c.nome);
  $('#linha-status').textContent = `${noAr.length ? `${noAr.slice(0, 2).join(' e ')} no ar` : 'Nenhuma campanha no ar'} · atualizado às ${hora(r.gerado_em)}`;
  const nDados = new Set(r.avisos_dados.map((d) => d.campanha)).size;
  const selo = $('#selo-dados');
  selo.textContent = nDados ? `Dados: ${nDados} campanha${nDados > 1 ? 's' : ''} com falha` : 'Dados: ok';
  selo.className = `chip selo ${nDados ? 'problema' : 'ok'}`;
  const n = r.alertas_abertos.total;
  for (const b of [$('#badge-alertas'), $('#sino-n')]) { b.hidden = !n; b.textContent = String(n); }
}
async function atualizarCabecalho() {
  preencherCabecalho(await api(`/api/torre/visao-geral?${consultaFiltros()}`));
}

// ---------- 1. Visão geral ----------
async function atualizarVisao() {
  const r = await api(`/api/torre/visao-geral?${consultaFiltros()}`);
  preencherCabecalho(r);
  const v = r.veredito;
  const critico = r.jornadas.some((j) => j.status === 'critico');
  const atencao = r.jornadas.some((j) => j.status === 'atencao') || r.avisos_dados.length;
  $('#vg-titulo').textContent = critico ? 'Uma jornada crítica está custando vendas agora'
    : atencao ? 'Há pontos de atenção nas jornadas' : 'As jornadas estão dentro do normal';
  $('#vg-sub').textContent = `Período: ${nomePeriodo()}${estado.filtros.campanha ? ` · ${nomeCampanha(estado.filtros.campanha)}` : ' · todas as campanhas'}.`;

  // Veredito: jornada da campanha.
  const jc = r.jornadas[0];
  const status = jc?.status ?? 'sem_dados';
  const banner = el('section', { class: `veredito ${status}` },
    el('div', {},
      el('div', {}, chipStatus(status), ' ', el('span', { class: 'chip', text: v.titulo }), v.confianca ? el('span', { class: 'chip confianca', text: `Confiança ${v.confianca}` }) : null),
      el('h2'),
      el('p', { text: v.texto }),
      el('div', { class: 'meta', text: `Fonte: métricas do app (agregadas) · ${nomePeriodo()} · ${hora(r.gerado_em)}` })),
    el('div', { class: 'acoes' },
      el('button', { type: 'button', class: 'btn', 'data-ir': 'impacto', text: 'Ver impacto' }),
      v.tipo === 'tecnica' ? botaoChamado('Acionar time técnico', 'btn pri') : null));
  // Título do banner: a frase de negócio ("3 em cada 4 desistem na tela X").
  const etapa = v.etapa_nome;
  const h2 = banner.querySelector('h2');
  if (v.tipo === 'tecnica' && etapa) {
    const al = r.alertas.find((a) => a.id.startsWith('tecnica:'));
    h2.textContent = al ? al.titulo : `${jc.nome}: clientes desistindo na ${etapa.toLowerCase()}`;
  } else h2.textContent = jc ? `${jc.nome}: ${jc.resumo.toLowerCase()}` : 'Sem dados';
  $('#vg-veredito').replaceChildren(banner);

  // Avisos de dado (rastreamento quebrado).
  $('#vg-dados').replaceChildren(...r.avisos_dados.slice(0, 2).map((d) => el('section', { class: 'aviso-dado' },
    el('div', {}, el('strong', { text: 'Atenção · dados — ' }), el('span', { text: `${d.campanha_nome}: ${d.texto}` })),
    el('button', { type: 'button', class: 'btn fino', text: 'Ver rastreamento' }))));
  for (const b of $$('#vg-dados button')) b.addEventListener('click', () => $('#selo-dados').click());

  // KPIs.
  const difPts = r.conversao != null && r.conversao_normal != null ? (r.conversao - r.conversao_normal) * 100 : null;
  const horas = { '15m': 0.25, '1h': 1, '6h': 6, '24h': 24, '7d': 168 }[$('#periodo').value];
  $('#vg-kpis').replaceChildren(
    kpi(termo('conversao', 'Conversão das campanhas'), pct(r.conversao),
      difPts == null ? 'sem normal para comparar' : `${difPts < 0 ? '▼' : '▲'} ${num(Math.abs(difPts), 1)} pts contra o normal`, difPts != null && difPts < -1 ? 'ruim' : 'bom'),
    kpi(termo('receita_risco', 'Receita em risco por hora'), r.impacto ? `${reais(r.impacto.receita_perdida_brl / horas)}/h` : 'R$ 0',
      r.impacto ? `média do período, premissas fictícias` : 'sem desistência acima do normal', r.impacto ? 'ruim' : ''),
    kpi('Alertas abertos', num(r.alertas_abertos.total), r.alertas_abertos.criticos ? `${r.alertas_abertos.criticos} crítico(s)` : 'nenhum crítico', r.alertas_abertos.criticos ? 'ruim' : ''),
    kpi('Causa provável', v.tipo === 'sem_desvio' ? '—' : CAUSA[v.tipo]?.[0] ?? '—', v.confianca ? `confiança ${v.confianca}` : 'sem desvio relevante'),
    kpi(termo('sessoes_sem_travamento', 'Sessões sem travamento'), pct(r.sessoes_sem_travamento, 2), 'meta: acima de 99,5%',
      r.sessoes_sem_travamento != null && r.sessoes_sem_travamento < 0.995 ? 'ruim' : 'bom'));

  // Jornadas.
  $('#vg-jornadas').replaceChildren(...r.jornadas.map((j) => el('section', { class: `card jornada ${j.status}` },
    el('div', { class: 'topo-j' }, el('strong', { text: j.nome }), chipStatus(j.status)),
    el('div', { class: 'conv', text: pct(j.conversao, 0) }),
    el('div', { class: 'sub', text: `conversão · normal ${pct(j.normal, 0)}` }),
    el('div', { class: 'resumo', text: j.resumo }))));

  // Últimos alertas e sugestão.
  $('#vg-alertas').replaceChildren(...(r.alertas.length ? r.alertas.slice(0, 3).map((a) => cartaoAlerta(a, true)) : [el('p', { class: 'ok-msg', text: 'Nenhum alerta aberto agora.' })]));
  const sug = $('#vg-sugestao');
  if (v.tipo === 'tecnica') {
    sug.replaceChildren(
      el('p', { text: `Pausar a mídia paga da campanha até a ${v.etapa_nome?.toLowerCase() ?? 'tela'} voltar ao normal e acionar o time técnico com a evidência. A causa provável é técnica, não a criação nem a oferta.` }),
      el('div', { class: 'acoes' }, botaoChamado('Acionar time técnico', 'btn pri'), botaoPerguntar('Perguntar à IA', 'Por que a conversão da campanha caiu e quanto isso custou?')));
  } else if (v.tipo === 'negocio') {
    sug.replaceChildren(el('p', { text: 'O app está normal. Revisar oferta, público e mensagem da campanha com o time de growth.' }),
      botaoPerguntar('Perguntar à IA', 'Por que a campanha está abaixo do normal se o app está normal?'));
  } else if (r.avisos_dados.length) {
    sug.replaceChildren(el('p', { text: 'Não tomar decisão com o relatório da campanha com rastreamento falho até o time de dados normalizar o envio dos eventos.' }));
  } else {
    sug.replaceChildren(el('p', { text: 'Nada a fazer agora. Acompanhe as campanhas no ar.' }));
  }
}

function botaoChamado(rotulo, classe) {
  const b = el('button', { type: 'button', class: classe, text: rotulo });
  b.addEventListener('click', abrirChamado);
  return b;
}
function botaoPerguntar(rotulo, pergunta) {
  const b = el('button', { type: 'button', class: 'btn', text: rotulo });
  b.addEventListener('click', () => { abrirChat(); $('#pergunta').value = pergunta; perguntar(); });
  return b;
}

// ---------- Indicadores escolhidos (self-service) ----------
function montarEscolha() {
  const lista = $('#lista-escolha');
  lista.replaceChildren();
  for (const i of estado.detalhe.indicadores) {
    const cb = el('input', { type: 'checkbox', value: i.id });
    cb.checked = estado.escolhidos.includes(i.id);
    const rotulo = el('span', {}, el('strong', { text: i.nome }), i.origem === 'cadastrado' ? el('span', { class: 'novo', text: 'novo' }) : null,
      el('br'), el('span', { class: 'sub', text: i.pergunta }));
    lista.append(el('label', {}, cb, rotulo));
  }
}
$('#abrir-escolha').addEventListener('click', () => { $('#escolha').hidden = !$('#escolha').hidden; });
$('#salvar-escolha').addEventListener('click', async () => {
  const ids = $$('#lista-escolha input:checked').map((c) => c.value);
  estado.escolhidos = (await api(`/api/preferencias/${encodeURIComponent(estado.jornada)}`, {
    method: 'PUT', body: JSON.stringify({ indicadores: ids }),
  })).indicadores;
  $('#escolha').hidden = true;
  atualizarCartoes();
});

async function atualizarCartoes() {
  const p = consultaFiltros();
  const dados = await Promise.all(estado.escolhidos.map((id) =>
    api(`/api/jornadas/${estado.jornada}/indicadores/${encodeURIComponent(id)}?${p}`).catch(() => null)));
  const area = $('#cartoes');
  area.replaceChildren();
  dados.forEach((d, k) => {
    const meta = estado.detalhe.indicadores.find((i) => i.id === estado.escolhidos[k]);
    if (!d || !meta) return;
    area.append(el('div', { class: 'indicador', title: meta.pergunta },
      el('div', { class: 'nome' }, meta.nome, meta.origem === 'cadastrado' ? el('span', { class: 'novo', text: 'novo' }) : null),
      el('div', { class: 'valor', text: fmt(d.valor, d.formato) }),
      sparkline(d.serie, d.bom_quando)));
  });
}

function sparkline(serie, bomQuando) {
  const w = 180, h = 34;
  const s = svg('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: h });
  const pts = serie.filter(([, v]) => v != null);
  if (pts.length < 2) return s;
  const ts = pts.map((p) => p[0]), vs = pts.map((p) => p[1]);
  const [t0, t1] = [Math.min(...ts), Math.max(...ts)], [v0, v1] = [Math.min(...vs), Math.max(...vs)];
  const x = (t) => ((t - t0) / (t1 - t0 || 1)) * w, y = (v) => h - 3 - ((v - v0) / (v1 - v0 || 1)) * (h - 6);
  const ultimo = vs[vs.length - 1], primeiro = vs[0];
  const piorou = bomQuando === 'maior' ? ultimo < primeiro * 0.8 : bomQuando === 'menor' ? ultimo > primeiro * 1.25 : false;
  s.append(svg('polyline', { points: pts.map(([t, v]) => `${x(t)},${y(v)}`).join(' '), fill: 'none', stroke: piorou ? '#C2410C' : '#0ABAB5', 'stroke-width': 2 }));
  return s;
}

// ---------- 2. Saúde do app ----------
async function atualizarSaude() {
  const r = await api(`/api/torre/saude?${consultaFiltros()}`);
  const v = r.veredito;
  const lt = r.linha_do_tempo;
  if (v.tipo === 'tecnica') {
    const normal = r.kpis.tempo_abrir_normal;
    const vezes = normal ? r.kpis.tempo_abrir_pior / normal : null;
    $('#sa-titulo').textContent = `${v.segmentos_lentos.length === 1 ? `A versão ${v.segmentos_lentos[0]} deixou` : `${v.segmentos_lentos.join(' e ')} deixaram`} a ${v.etapa_nome.toLowerCase()} ${vezes ? `${num(vezes, 0)} vezes` : 'muito'} mais lenta`;
  } else $('#sa-titulo').textContent = 'O app está abrindo as telas no tempo normal';
  $('#sa-kpis').replaceChildren(
    kpi(termo('tempo_abrir', 'Tempo para a tela mais lenta abrir'), seg(r.kpis.tempo_abrir_pior), `normal ${seg(r.kpis.tempo_abrir_normal)}`, r.kpis.tempo_abrir_pior > (lt.limite_abertura_segundos ?? 3) * 2 ? 'ruim' : 'bom'),
    kpi('Erros por 100 clientes', num(r.kpis.erros_por_100, 1), 'média das etapas da jornada'),
    kpi(termo('sessoes_sem_travamento', 'Sessões sem travamento'), pct(r.kpis.sessoes_sem_travamento, 2), 'meta: acima de 99,5%', r.kpis.sessoes_sem_travamento != null && r.kpis.sessoes_sem_travamento < 0.995 ? 'ruim' : 'bom'),
    kpi(termo('desistencia', 'Desistências esperando'), num(r.kpis.desistencias), nomePeriodo()));

  $('#sa-grafico-titulo').textContent = `Tempo para a ${lt.etapa_nome.toLowerCase()} abrir (95% dos clientes)`;
  $('#sa-grafico-sub').textContent = `normal até ${lt.limite_abertura_segundos} s`;
  graficoTempo(lt);

  const maxF = Math.max(...r.por_versao.map((x) => x.fracao_clientes ?? 0), 0.01);
  const lentos = new Set(v.segmentos_lentos);
  $('#sa-versoes').replaceChildren(el('div', { class: 'barras' }, ...r.por_versao.map((x) => el('div', { class: 'linha' },
    el('span', { text: x.rotulo }),
    el('div', { class: 'barra', title: `${pct(x.fracao_clientes, 0)} dos clientes` }, el('div', { class: lentos.has(x.rotulo) ? 'pior' : '', largura: `${Math.max(3, ((x.fracao_clientes ?? 0) / maxF) * 100)}%` })),
    el('span', { class: 'num', text: pct(x.conversao, 0) })))),
  el('p', { class: 'sub', text: 'Número à direita: conversão da jornada naquela versão.' }));

  $('#sa-telas').replaceChildren(...r.telas.map((t) => el('tr', {},
    el('td', { text: t.tela }), el('td', { class: 'sub', text: t.jornada }),
    el('td', { class: `num ${t.status === 'critico' ? 'ruim' : ''}`, text: seg(t.abertura_p95) }),
    el('td', { class: 'num', text: num(t.erros_por_100, 1) }), el('td', {}, chipStatus(t.status)))));

  const ra = r.rastreamento;
  const linhasR = [
    ...ra.por_campanha.map((x) => ({ ...x, rotulo: x.campanha_nome })),
    ...ra.por_evento.map((x) => ({ ...x, rotulo: 'Todas' })),
  ];
  const stR = (f) => (f == null ? 'sem_dados' : f < ra.limite_atencao ? 'critico' : f < 0.95 ? 'atencao' : 'normal');
  $('#sa-rastreamento').replaceChildren(...linhasR.map((x) => el('tr', {},
    el('td', { text: x.evento_nome }), el('td', { text: x.rotulo }),
    el('td', { class: `num ${stR(x.fracao) === 'critico' ? 'ruim' : ''}`, text: pct(x.fracao, 0) }), el('td', {}, chipStatus(stR(x.fracao))))));

  const stC = (f) => (f == null ? 'sem_dados' : f < r.canais.limite_atencao ? (f < 0.85 ? 'critico' : 'atencao') : 'normal');
  $('#sa-canais').replaceChildren(...r.canais.canais.map((c) => el('tr', {},
    el('td', { text: c.nome }), el('td', { class: 'num', text: num(c.enviadas) }),
    el('td', { class: 'num', text: `${num(c.entregues)} (${pct(c.fracao, 0)})` }), el('td', {}, chipStatus(stC(c.fracao))))));
}

function graficoTempo(lt) {
  const W = 1100, H = 280, m = { l: 50, r: 20, t: 26, b: 28 };
  const area = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Tempo para a tela abrir ao longo do período' });
  const todos = lt.series.flatMap((s) => s.pontos.map((p) => p[1])).filter((v) => v != null);
  if (!todos.length) { $('#sa-grafico').replaceChildren(el('p', { class: 'sub', text: 'Sem dados no período.' })); $('#sa-legenda').replaceChildren(); return; }
  const t0 = lt.inicio, t1 = lt.fim;
  const maxV = Math.max(lt.limite_abertura_segundos * 2, ...todos) * 1.1;
  const x = (t) => m.l + ((t - t0) / (t1 - t0 || 1)) * (W - m.l - m.r);
  const y = (v) => H - m.b - (v / maxV) * (H - m.t - m.b);
  // Faixa normal (até o limite de abertura).
  area.append(svg('rect', { x: m.l, y: y(lt.limite_abertura_segundos), width: W - m.l - m.r, height: y(0) - y(lt.limite_abertura_segundos), fill: '#0ABAB5', 'fill-opacity': 0.1 }));
  for (let k = 0; k <= 4; k++) {
    const v = (maxV * k) / 4, yy = y(v);
    area.append(svg('line', { x1: m.l, x2: W - m.r, y1: yy, y2: yy, stroke: '#8894a0', 'stroke-opacity': 0.25 }));
    const tx = svg('text', { x: m.l - 8, y: yy + 4, 'text-anchor': 'end' }); tx.textContent = `${Math.round(v)} s`; area.append(tx);
  }
  for (let k = 0; k <= 6; k++) {
    const t = t0 + ((t1 - t0) * k) / 6;
    const tx = svg('text', { x: x(t), y: H - 8, 'text-anchor': 'middle' });
    tx.textContent = hora(new Date(t * 1000).toISOString());
    area.append(tx);
  }
  // Marcos: campanha no ar e versão nova (F8).
  for (const mk of lt.marcos) {
    const xx = x(mk.t);
    area.append(svg('line', { x1: xx, x2: xx, y1: m.t - 6, y2: H - m.b, stroke: mk.tipo === 'versao' ? '#C2410C' : '#0B6FB8', 'stroke-dasharray': '4 4', 'stroke-width': 1.5 }));
    const tx = svg('text', { x: xx + 4, y: m.t - 10 + (mk.tipo === 'versao' ? 0 : 12) }); tx.textContent = `${mk.rotulo} · ${hora(new Date(mk.t * 1000).toISOString())}`; area.append(tx);
  }
  const cores = ['var(--serie-2)', 'var(--serie-1)'];
  lt.series.forEach((s, k) => {
    const segs = []; let atual = [];
    for (const [t, v] of s.pontos) { if (v == null) { if (atual.length) segs.push(atual); atual = []; } else atual.push(`${x(t)},${y(Math.min(v, maxV))}`); }
    if (atual.length) segs.push(atual);
    for (const sg of segs) {
      const pl = svg('polyline', { points: sg.join(' '), fill: 'none', 'stroke-width': 2.5 });
      pl.style.stroke = cores[k % cores.length];
      area.append(pl);
    }
  });
  $('#sa-grafico').replaceChildren(area);
  $('#sa-legenda').replaceChildren(...lt.series.map((s, k) => { const sp = el('span', { text: s.rotulo }); sp.style.setProperty('--cor', cores[k % cores.length]); return sp; }),
    el('span', { class: 'sub', text: 'Faixa clara: normal · tracejado: campanha no ar ou versão nova' }));
}

// ---------- 3. Impacto em vendas ----------
async function atualizarImpacto() {
  const r = await api(`/api/torre/impacto?${consultaFiltros()}`);
  const i = r.impacto;
  const v = r.veredito;
  $('#im-titulo').textContent = i ? `A falha custou cerca de ${reais(i.receita_perdida_brl)} em vendas (${r.periodo})` : 'Sem perda de vendas atribuída a falha no período';
  $('#im-kpis').replaceChildren(
    kpi(termo('desistencia', 'Desistências a mais'), num(i?.desistencias_a_mais ?? 0), 'acima do normal'),
    kpi('Compras perdidas', num(i?.compras_perdidas ?? 0), 'estimativa'),
    kpi(termo('receita_risco', 'Receita perdida'), reais(i?.receita_perdida_brl ?? 0), 'estimativa, ticket fictício', i ? 'ruim' : ''),
    kpi('Mídia paga sem retorno', reais(i?.midia_sem_retorno_brl ?? 0), 'estimativa, custo fictício'),
    kpi('Perdido em campanhas com falha', reais(r.perdido_campanhas_brl), `${r.falhas_registradas} campanha(s) com problema no histórico`));

  $('#im-funil').replaceChildren(...r.etapas.map((e) => el('tr', {},
    el('td', { text: e.nome }), el('td', { class: 'num', text: num(e.clientes) }),
    el('td', { class: `num ${e.avancaram != null && e.avancaram_normal && e.avancaram < e.avancaram_normal * 0.85 ? 'ruim' : ''}`, text: e.avancaram == null ? '—' : pct(e.avancaram, 0) }),
    el('td', { class: 'num sub', text: e.avancaram_normal == null ? '—' : pct(e.avancaram_normal, 0) }),
    el('td', { class: `num ${e.lenta ? 'ruim' : ''}`, text: `${seg(e.abertura_p95)} (${seg(e.abertura_p95_normal)})` }),
    el('td', { class: 'num', text: num(e.erros_por_100, 1) }))));

  const d = $('#im-diagnostico');
  const classe = { tecnica: 'critico', dado: 'atencao', negocio: 'info', sem_desvio: 'normal' }[v.tipo] ?? '';
  d.replaceChildren(
    el('p', { class: 'lbl', text: 'Diagnóstico' }),
    el('h2', {}, el('span', { text: v.titulo }), ' ', v.confianca ? el('span', { class: `chip ${classe} confianca` }, termo('confianca', `Confiança ${v.confianca}`)) : null),
    el('p', { text: v.texto }),
    v.evidencias.length ? el('ul', { class: 'evidencias' }, ...v.evidencias.map((x) => el('li', { text: x }))) : null,
    i ? el('p', { class: 'lbl', text: 'Premissas do cálculo' }) : null,
    i ? el('ul', { class: 'premissas' }, ...i.premissas.map((x) => el('li', { text: x }))) : null,
    i ? el('p', { class: 'sub', text: r.premissas_observacao }) : null,
    el('div', { class: 'acoes' }, v.tipo === 'tecnica' ? botaoChamado('Acionar time técnico', 'btn pri') : null,
      botaoPerguntar('Perguntar à IA', 'Quanto a falha da campanha custou e qual a causa provável?')));
  aplicarGlossario(d);

  $('#im-ranking-sub').textContent = 'A partir do histórico de campanhas (snapshots e campanhas no ar)';
  $('#im-ranking').replaceChildren(...(r.ranking.length ? r.ranking.map((x) => el('tr', {},
    el('td', {}, el('strong', { text: x.nome }), el('br'), el('span', { class: 'sub', text: `${dataHora(x.inicio)} a ${dataHora(x.fim)}` })),
    el('td', { text: x.problema }), el('td', {}, chipCausa(x.tipo)),
    el('td', { class: 'num', text: x.receita_perdida_brl ? reais(x.receita_perdida_brl) : '—' })))
    : [el('tr', {}, el('td', { colspan: '4', class: 'sub', text: 'Nenhuma falha registrada nas campanhas cadastradas.' }))]));
}

// ---------- 4. Histórico de campanhas ----------
async function atualizarHistorico() {
  const r = await api('/api/torre/historico');
  $('#hi-tabela').replaceChildren(...(r.campanhas.length ? r.campanhas.map((c) => {
    const abaixo = c.meta != null && c.conversao != null && c.conversao < c.meta;
    const linha = el('tr', {},
      el('td', {}, el('strong', { text: c.nome }), el('br'), el('span', { class: 'sub', text: `${c.etiqueta}${c.congelada ? ' · snapshot' : ''}` })),
      el('td', { class: 'sub', text: `${dataHora(c.inicio)} a ${dataHora(c.fim)}` }),
      el('td', { class: `num ${abaixo ? 'ruim' : ''}`, text: pct(c.conversao) }),
      el('td', { class: 'num sub', text: c.meta == null ? '—' : pct(c.meta) }),
      el('td', { text: c.problema }), el('td', {}, chipCausa(c.tipo)));
    linha.addEventListener('click', () => verCampanha(c.id));
    linha.title = 'Clique para ver o resultado da campanha';
    return linha;
  }) : [el('tr', {}, el('td', { colspan: '6', class: 'sub', text: 'Nenhuma campanha cadastrada ainda. Use "Nova campanha" abaixo.' }))]));
}

// ---------- 5. Central de alertas ----------
function cartaoAlerta(a, resumido = false) {
  const c = el('article', { class: `alerta ${a.severidade}` },
    el('div', { class: 'cab' }, chipStatus(a.severidade), el('span', { class: 'chip', text: a.tipo }), el('span', { text: `desde ${hora(a.em)}` })),
    el('h3', { text: a.titulo }),
    resumido ? null : el('p', { text: a.texto }),
    a.impacto ? el('div', { class: 'impacto', text: a.impacto }) : null,
    a.assumido ? el('div', { class: 'assumido', text: `Assumido pelo perfil ${a.assumido.perfil === 'tecnico' ? 'técnico' : 'negócio'} às ${hora(a.assumido.em)}` }) : null);
  if (!resumido) {
    const acoes = el('div', { class: 'acoes' });
    if (!a.assumido) {
      const b = el('button', { type: 'button', class: 'btn fino', text: 'Assumir' });
      b.addEventListener('click', async () => {
        await api(`/api/torre/alertas/${encodeURIComponent(a.id)}/assumir`, { method: 'POST' }).catch((e) => alert(e.message));
        atualizarAlertas();
      });
      acoes.append(b);
    }
    if (a.tipo === 'App' || a.id.startsWith('tecnica:') || a.impacto?.includes('técnica')) acoes.append(botaoChamado('Acionar time', 'btn fino pri'));
    else acoes.append(el('span', { class: 'sub', text: a.acao }));
    c.append(acoes);
  }
  return c;
}

async function atualizarAlertas() {
  const r = await api(`/api/torre/alertas?${consultaFiltros()}`);
  estado.alertas = r.alertas;
  desenharAlertas();
  $('#al-regras').replaceChildren(...r.regras.map((x) => el('li', {}, el('span', { text: x }), el('span', { class: 'chip ok', text: 'Ativa' }))));
}
function desenharAlertas() {
  const lista = (estado.alertas ?? []).filter((a) => !estado.tipoAlerta || a.tipo === estado.tipoAlerta);
  $('#al-lista').replaceChildren(...(lista.length ? lista.map((a) => cartaoAlerta(a)) : [el('section', { class: 'card' }, el('p', { class: 'ok-msg', text: 'Nenhum alerta deste tipo agora.' }))]));
}
for (const b of $$('.abas .aba')) {
  b.addEventListener('click', () => {
    estado.tipoAlerta = b.dataset.tipo;
    for (const x of $$('.abas .aba')) x.classList.toggle('ativa', x === b);
    desenharAlertas();
  });
}

// ---------- 6. Custos (futuro) ----------
async function atualizarCusto() {
  const r = await api(`/api/jornadas/${estado.jornada}/custo?periodo=${$('#periodo').value}`);
  const usd = (v) => `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const tabela = el('table', { class: 't' },
    el('thead', {}, el('tr', {}, el('th', { text: 'Sinal' }), el('th', { class: 'num', text: 'No período' }), el('th', { class: 'num', text: 'Projeção/mês' }), el('th', { class: 'num', text: 'Custo estimado/mês' }))),
    el('tbody', {}, ...r.itens.map((i) => el('tr', {}, el('td', { text: i.sinal }), el('td', { class: 'num', text: num(i.volume_periodo) }),
      el('td', { class: 'num', text: num(i.projecao_mes) }), el('td', { class: 'num', text: usd(i.custo_mes_usd) }))),
    el('tr', {}, el('td', {}, el('strong', { text: 'Total' })), el('td'), el('td'), el('td', { class: 'num' }, el('strong', { text: usd(r.total_mes_usd) })))));
  $('#custo').replaceChildren(tabela, el('p', { class: 'sub', text: r.observacao }));
}

// ---------- Chamado pré-preenchido (F9) ----------
async function abrirChamado() {
  const d = $('#dialogo-chamado');
  $('#chamado-conteudo').replaceChildren(el('p', { class: 'carregando', text: 'Montando o chamado…' }));
  $('#chamado-copiado').textContent = '';
  d.showModal();
  try {
    const r = await api(`/api/torre/chamado?${consultaFiltros()}`);
    estado.textoChamado = r.texto;
    $('#chamado-conteudo').replaceChildren(
      el('h3', { text: r.titulo }),
      el('table', { class: 't' }, el('tbody', {}, ...r.campos.map((c) => el('tr', {}, el('td', { class: 'sub', text: c.campo }), el('td', { text: c.valor }))))),
      el('p', { class: 'lbl', text: 'Texto que será copiado' }), el('pre', { text: r.texto }));
  } catch (e) {
    $('#chamado-conteudo').replaceChildren(el('p', { class: 'erro', text: e.message }));
  }
}
$('#fechar-chamado').addEventListener('click', () => $('#dialogo-chamado').close());
$('#copiar-chamado').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(estado.textoChamado ?? '');
    $('#chamado-copiado').textContent = 'Copiado. Cole na ferramenta de chamados do time.';
  } catch {
    $('#chamado-copiado').textContent = 'Não deu para copiar automaticamente: selecione o texto acima.';
  }
});

// ---------- Área técnica ----------
async function atualizarDiagnostico() {
  const r = await api(`/api/jornadas/${estado.jornada}/diagnostico?periodo=${$('#periodo').value}`);
  const tabela = el('table', { class: 't' }, el('thead', {}, el('tr', {}, el('th', { text: 'Rota do backend' }), el('th', { class: 'num', text: 'Chamadas lentas (amostra)' }), el('th', { class: 'num', text: 'Pior tempo' }))));
  const corpo = el('tbody');
  for (const x of r.chamadas_lentas_por_rota) {
    corpo.append(el('tr', {}, el('td', {}, el('code', { text: x.rota })), el('td', { class: 'num', text: num(x.chamadas_amostradas) }), el('td', { class: 'num', text: seg(x.pior_segundos) })));
  }
  if (!r.chamadas_lentas_por_rota.length) corpo.append(el('tr', {}, el('td', { colspan: '3', text: 'Nenhuma chamada acima de 5 s no período.' })));
  tabela.append(corpo);
  const logs = el('p', { text: `Logs no período: ${num(r.eventos_de_log.crashes)} crashes do app e ${num(r.eventos_de_log.consultas_lentas)} avisos de consulta lenta no banco.` });
  $('#diagnostico').replaceChildren(tabela, logs, el('p', { class: 'sub', text: r.observacao }));
}

async function carregarMetricasDisponiveis() {
  const r = await api('/api/catalogo/metricas');
  $('#metricas-disponiveis').replaceChildren(...r.metricas.flatMap((m, k) => [k ? ', ' : '', el('code', { text: m })]));
  const ta = $('#form-indicador textarea');
  if (!ta.value) ta.value = 'sum(increase(app_crash_total{os="android", {{filtros}}}[{{periodo}}]))';
}

const dadosIndicador = () => Object.fromEntries(new FormData($('#form-indicador')));

$('#testar-indicador').addEventListener('click', async () => {
  const out = $('#resultado-indicador');
  out.className = ''; out.textContent = 'Testando...';
  try {
    const d = dadosIndicador();
    const r = await api(`/api/catalogo/jornadas/${estado.jornada}/indicadores/teste`, { method: 'POST', body: JSON.stringify({ consulta: d.consulta }) });
    out.textContent = `Consulta válida. Valor na última hora: ${fmt(r.valor_ultima_hora, d.formato)}`;
  } catch (e) { out.className = 'erro'; out.textContent = e.message; }
});

$('#form-indicador').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const out = $('#resultado-indicador');
  out.className = ''; out.textContent = 'Cadastrando...';
  try {
    const r = await api(`/api/catalogo/jornadas/${estado.jornada}/indicadores`, { method: 'POST', body: JSON.stringify(dadosIndicador()) });
    out.textContent = `"${r.nome}" cadastrado. O negócio já pode escolher este indicador.`;
    ev.target.reset();
    await carregarDetalhe();
    listarCadastrados();
  } catch (e) { out.className = 'erro'; out.textContent = e.message; }
});

async function listarCadastrados() {
  const cad = estado.detalhe.indicadores.filter((i) => i.origem === 'cadastrado');
  const area = $('#cadastrados');
  area.replaceChildren();
  if (!cad.length) return;
  const corpo = el('tbody');
  for (const i of cad) {
    const rem = el('button', { type: 'button', class: 'btn fino', text: 'Remover' });
    rem.addEventListener('click', async () => {
      await api(`/api/catalogo/jornadas/${estado.jornada}/indicadores/${encodeURIComponent(i.id)}`, { method: 'DELETE' });
      await carregarDetalhe(); listarCadastrados();
    });
    corpo.append(el('tr', {}, el('td', { text: i.nome }), el('td', {}, el('code', { text: i.consulta })), el('td', {}, rem)));
  }
  area.append(el('h2', { text: 'Indicadores cadastrados pela interface' }),
    el('table', { class: 't' }, el('thead', {}, el('tr', {}, el('th', { text: 'Indicador' }), el('th', { text: 'Consulta' }), el('th'))), corpo));
}

// ---------- Assistente (gaveta flutuante) ----------
function abrirChat() {
  $('#chat').hidden = false;
  $('#abrir-chat').hidden = true;
  $('#pergunta').focus();
}
$('#abrir-chat').addEventListener('click', abrirChat);
$('#fechar-chat').addEventListener('click', () => { $('#chat').hidden = true; $('#abrir-chat').hidden = false; });
$('#ver-historico').addEventListener('click', () => { $('#historico-chats').hidden = !$('#historico-chats').hidden; carregarChats(); });

async function carregarAssistente() {
  const e = await api(`/api/assistente?jornada=${encodeURIComponent(estado.jornada)}`).catch(() => null);
  const ligado = !!e?.ligado;
  $('#assistente-estado').textContent = ligado ? `IA: ${e.modelo}` : 'IA desligada';
  $('#assistente-estado').title = ligado ? `Provedor ${e.provedor}, configurado no .env` : 'Configure LLM_PROVEDOR no .env';
  $('#pergunta').disabled = !ligado;
  $('#enviar-pergunta').disabled = !ligado;
  const iniciais = $('#assistente-iniciais');
  iniciais.replaceChildren();
  const extras = ['Foi técnico, de dado ou de negócio? Quanto custou?', 'Os eventos das campanhas estão chegando certo?'];
  if (ligado) for (const q of [...extras, ...(e.perguntas_iniciais ?? [])].slice(0, 5)) iniciais.append(chipPergunta(q));
}

function chipPergunta(texto) {
  const b = el('button', { type: 'button', class: 'chip-pergunta', text: texto });
  b.addEventListener('click', () => { $('#pergunta').value = texto; perguntar(); });
  return b;
}

$('#form-pergunta').addEventListener('submit', (ev) => { ev.preventDefault(); perguntar(); });

function rolarParaFim() {
  const c = $('#conversa');
  c.scrollTop = c.scrollHeight;
}

function balaoPergunta(texto, em) {
  return el('div', { class: 'msg-usuario' }, el('div', { class: 'balao' }, el('div', { text: texto }), el('div', { class: 'hora', text: hora(em) })));
}

async function perguntar() {
  const texto = $('#pergunta').value.trim();
  if (texto.length < 3) return;
  abrirChat();
  const erro = $('#assistente-erro');
  erro.hidden = true;
  $('#enviar-pergunta').disabled = true;
  $('#boas-vindas').hidden = true;
  $('#historico-chats').hidden = true;
  const conversa = $('#conversa');
  const eco = balaoPergunta(texto, new Date().toISOString());
  const espera = el('div', { class: 'resposta carregando', text: 'Consultando o catálogo e os dados…' });
  conversa.append(eco, espera);
  rolarParaFim();
  $('#pergunta').value = '';
  try {
    const r = await api('/api/assistente/perguntas', {
      method: 'POST',
      body: JSON.stringify({ jornada: estado.jornada, pergunta: texto, periodo: $('#periodo').value, ...(estado.conversa ? { conversa: estado.conversa } : {}) }),
    });
    estado.conversa = r.conversa;
    // O eco mostra a pergunta como foi guardada (com dados pessoais mascarados).
    eco.replaceWith(balaoPergunta(r.pergunta, r.gerada_em));
    const cartao = cartaoResposta(r);
    espera.replaceWith(cartao);
    selecionarResposta(cartao, r);
    rolarParaFim();
    carregarChats();
  } catch (e) {
    espera.remove();
    eco.remove();
    $('#pergunta').value = texto;
    erro.textContent = e.message;
    erro.hidden = false;
    if (!conversa.querySelector('.resposta')) $('#boas-vindas').hidden = false;
  } finally {
    $('#enviar-pergunta').disabled = false;
  }
}

function cartaoResposta(r) {
  const c = el('div', { class: 'resposta', tabindex: '0', title: 'Clique para ver como foi calculada' });
  if (r.destaque) {
    c.append(el('div', { class: 'numero' },
      el('div', { class: 'sub', text: r.destaque.nome }),
      el('div', { class: 'valor', text: r.destaque.valor_formatado }),
      r.grafico ? sparkline(r.grafico.serie, null) : null,
      el('div', { class: 'sub', text: `período: ${r.destaque.periodo}` })));
  }
  c.append(el('p', { class: 'texto', text: r.texto }));
  for (const comp of r.comparacoes ?? []) c.append(blocoComparacao(comp));
  if (r.funil) c.append(blocoFunil(r.funil));
  if (r.sem_dados && /\d/.test(r.texto)) c.append(el('div', { class: 'aviso', text: 'Esta resposta não veio de nenhuma consulta aos dados. Não use números dela sem conferir no painel.' }));
  if (r.sugestoes?.length) {
    const chips = el('div', { class: 'chips' });
    for (const s of r.sugestoes) chips.append(chipPergunta(s));
    c.append(el('div', { class: 'sub', text: 'Perguntas relacionadas:' }), chips);
  }
  // Toda resposta mostra fonte, período e horário (regra da proposta).
  const fontes = r.fontes?.length ? `Fonte: ${r.fontes.join(', ')}` : 'Não consultou dados';
  c.append(el('div', { class: 'meta', text: `${fontes} · ${nomePeriodo()} · ${hora(r.gerada_em)}${r.em_cache ? ' · em cache' : ''} · gerada por IA a partir do catálogo` }));
  const avaliar = el('div', { class: 'avaliar' }, el('span', { text: 'A resposta ajudou?' }));
  for (const [rotulo, util] of [['Sim', true], ['Não', false]]) {
    const b = el('button', { type: 'button', class: 'btn fino', text: rotulo });
    b.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      await api(`/api/assistente/respostas/${encodeURIComponent(r.id)}/avaliacao`, { method: 'POST', body: JSON.stringify({ util }) }).catch(() => null);
      avaliar.replaceChildren(el('span', { text: 'Obrigado. A avaliação ajuda a revisar o catálogo.' }));
    });
    avaliar.append(b);
  }
  c.append(avaliar);
  c.addEventListener('click', (ev) => { if (!ev.target.closest('button')) selecionarResposta(c, r); });
  c.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target === c) selecionarResposta(c, r); });
  return c;
}

function blocoComparacao(comp) {
  const caixa = el('div', { class: 'comparacao' }, el('div', { class: 'sub', text: `${comp.nome} por ${comp.comparado_por.toLowerCase()}` }));
  const validos = comp.linhas.filter((l) => l.valor != null);
  const max = Math.max(...validos.map((l) => l.valor), 0) || 1;
  // Destaca o pior valor segundo o catálogo (maior é bom ou menor é bom), só se ele se afasta do melhor.
  const ordem = [...validos].sort((a, b) => (comp.bom_quando === 'maior' ? a.valor - b.valor : b.valor - a.valor));
  const [piorCand, melhor] = [ordem[0], ordem[ordem.length - 1]];
  const pior = piorCand && melhor && Math.abs(piorCand.valor - melhor.valor) > Math.abs(melhor.valor) * 0.2 ? piorCand : null;
  for (const l of comp.linhas) {
    const barra = el('div', { class: 'barra' }, el('div', { class: l === pior ? 'pior' : '', largura: `${Math.max(2, ((l.valor ?? 0) / max) * 100)}%` }));
    caixa.append(el('div', { class: 'linha' }, el('span', { text: l.rotulo }), barra, el('span', { class: 'num', text: l.valor_formatado })));
  }
  return caixa;
}

function blocoFunil(etapas) {
  const caixa = el('div', { class: 'comparacao' }, el('div', { class: 'sub', text: 'Funil no período (clientes que viram cada tela)' }));
  const max = Math.max(...etapas.map((e) => e.clientes ?? 0), 0) || 1;
  for (const e of etapas) {
    const barra = el('div', { class: 'barra' }, el('div', { class: e.lenta ? 'pior' : '', largura: `${Math.max(2, ((e.clientes ?? 0) / max) * 100)}%` }));
    const tempo = e.abertura_p95 == null ? '' : ` · abre em ${seg(e.abertura_p95)}`;
    caixa.append(el('div', { class: 'linha' }, el('span', { text: e.etapa }), barra, el('span', { class: 'num', text: num(e.clientes) })));
    if (e.desistiram) caixa.append(el('div', { class: 'meta', text: `${num(e.desistiram)} desistiram esperando${tempo}` }));
  }
  return caixa;
}

// ---------- "Ver como calculei" (transparência técnica) ----------
function selecionarResposta(cartao, r) {
  for (const c of $$('#conversa .resposta.selecionada')) c.classList.remove('selecionada');
  cartao.classList.add('selecionada');
  mostrarTransparencia(r);
}

const ms = (v) => (v >= 1000 ? `${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} s` : `${v} ms`);

function mostrarTransparencia(r) {
  const t = r.transparencia;
  $('#transp-vazio').hidden = !!t;
  $('#transp-conteudo').hidden = !t;
  if (!t) return;
  const inds = $('#transp-indicadores');
  inds.replaceChildren();
  for (const i of t.indicadores) inds.append(el('li', {}, el('span', { text: i.nome }), el('code', { text: i.id })));
  if (!t.indicadores.length) inds.append(el('li', { class: 'sub', text: 'Nenhum indicador do catálogo; usou as ferramentas da Torre.' }));

  const consultas = $('#transp-consultas');
  consultas.replaceChildren();
  for (const ch of t.chamadas) {
    const args = Object.entries(ch.args).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
    const bloco = el('div', { class: 'transp-chamada' },
      el('div', {}, el('strong', { text: ch.descricao }), el('span', { class: 'sub', text: ` · ${ms(ch.ms)}${ch.erro ? ' · recusada' : ''}` })),
      el('div', { class: 'sub', text: `ferramenta ${ch.ferramenta}${args ? ` (${args})` : ''}` }));
    for (const q of ch.consultas.slice(0, 6)) {
      bloco.append(el('div', { class: 'sub', text: `${q.fonte} · ${q.linguagem} ${q.tipo} · ${q.series} série(s) · ${ms(q.ms)}` }), el('pre', { text: q.consulta }));
    }
    if (ch.consultas.length > 6) bloco.append(el('div', { class: 'sub', text: `+ ${ch.consultas.length - 6} consulta(s)` }));
    if (!ch.consultas.length) bloco.append(el('div', { class: 'sub', text: 'Leu só o catálogo, sem consulta a dados.' }));
    consultas.append(bloco);
  }
  if (!t.chamadas.length) consultas.append(el('p', { class: 'sub', text: 'Nenhuma ferramenta chamada.' }));

  const meta = $('#transp-meta');
  meta.replaceChildren();
  const linhas = [
    ['Processamento', `${t.provedor} · ${t.modelo}`],
    ['Tempo de execução', ms(t.tempo_ms)],
    ['Rodadas do modelo', String(t.rodadas)],
    ['Consultas', String(t.chamadas.reduce((n, c) => n + c.consultas.length, 0))],
    ['Fonte de dados', t.fontes.join(', ') || '—'],
    ['Tokens (entrada / saída)', `${t.tokens.entrada} / ${t.tokens.saida}`],
    ['Resposta em cache', r.em_cache ? 'sim' : 'não'],
  ];
  for (const [k, v] of linhas) meta.append(el('dt', { text: k }), el('dd', { text: v }));
}

// ---------- Histórico de conversas ----------
async function carregarChats() {
  const lista = $('#lista-chats');
  const conversas = await api('/api/assistente/conversas').catch(() => []);
  lista.replaceChildren();
  $('#sem-chats').hidden = conversas.length > 0;
  $('#apagar-chats').hidden = conversas.length === 0;
  for (const c of conversas) {
    const abrir = el('button', { type: 'button', class: 'item' },
      el('span', { text: c.titulo }),
      el('span', { class: 'sub', text: `${dataCurta(c.atualizada_em)} · ${c.mensagens} ${c.mensagens === 1 ? 'pergunta' : 'perguntas'}` }));
    abrir.addEventListener('click', () => abrirConversa(c.id));
    const apagar = el('button', { type: 'button', class: 'apagar', title: 'Apagar conversa', 'aria-label': 'Apagar conversa', text: '×' });
    apagar.addEventListener('click', async () => {
      if (!confirm('Apagar esta conversa? Não dá para desfazer.')) return;
      await api(`/api/assistente/conversas/${encodeURIComponent(c.id)}`, { method: 'DELETE' }).catch(() => null);
      if (estado.conversa === c.id) novoChat();
      carregarChats();
    });
    lista.append(el('li', { class: c.id === estado.conversa ? 'ativa' : '' }, abrir, apagar));
  }
}

async function abrirConversa(id) {
  const c = await api(`/api/assistente/conversas/${encodeURIComponent(id)}`).catch(() => null);
  if (!c) return carregarChats();
  abrirChat();
  $('#historico-chats').hidden = true;
  estado.conversa = c.id;
  const conversa = $('#conversa');
  conversa.replaceChildren($('#boas-vindas'));
  $('#boas-vindas').hidden = true;
  let ultimo = null;
  for (const m of c.mensagens) {
    ultimo = [cartaoResposta(m.resposta), m.resposta];
    conversa.append(balaoPergunta(m.pergunta, m.em), ultimo[0]);
  }
  if (ultimo) selecionarResposta(...ultimo);
  rolarParaFim();
}

function novoChat() {
  estado.conversa = null;
  $('#conversa').replaceChildren($('#boas-vindas'));
  $('#boas-vindas').hidden = false;
  $('#assistente-erro').hidden = true;
  $('#historico-chats').hidden = true;
  mostrarTransparencia({});
  abrirChat();
}
$('#novo-chat').addEventListener('click', novoChat);

$('#apagar-chats').addEventListener('click', async () => {
  if (!confirm('Apagar todo o seu histórico de conversas? Não dá para desfazer.')) return;
  await api('/api/assistente/conversas', { method: 'DELETE' }).catch(() => null);
  novoChat();
  carregarChats();
});

// ---------- Campanhas (gestão, visão e comparação) ----------
// Só o perfil de negócio vê os botões de escrita; o servidor também recusa (403) para o técnico.
const ROTULO_CANAL = { push: 'Push', email: 'E-mail', redes_sociais: 'Redes sociais', midia_paga: 'Mídia paga', crm: 'CRM', parceiros: 'Parceiros', outro: 'Outro' };
const ROTULO_STATUS = { planejada: 'planejada', ativa: 'no ar', terminada: 'terminou, falta encerrar', encerrada: 'encerrada' };
// datetime-local trabalha no horário local; a API recebe ISO em UTC.
const paraLocal = (iso) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

async function carregarCampanhas() {
  const negocio = estado.perfil === 'negocio';
  $('#nova-campanha').hidden = !negocio;
  try {
    await carregarNomesCampanhas();
  } catch (e) {
    $('#erro-campanhas').textContent = e.message;
    $('#erro-campanhas').hidden = false;
    return;
  }
  $('#erro-campanhas').hidden = true;
  const sel = $('#canal-campanha');
  if (!sel.childElementCount) for (const c of estado.canais ?? []) sel.append(el('option', { value: c, text: ROTULO_CANAL[c] ?? c }));
  // Sugestões de etiqueta: valores de origem que o app já envia (filtro "campanha" do catálogo).
  const lista = $('#etiquetas-vistas');
  lista.replaceChildren();
  for (const v of estado.detalhe.filtros.find((f) => f.id === 'campanha')?.valores ?? []) if (v.startsWith('campanha_')) lista.append(el('option', { value: v }));

  const corpo = $('#tabela-campanhas');
  corpo.replaceChildren();
  if (!estado.campanhas.length) {
    corpo.append(el('tr', {}, el('td', { colspan: '6', class: 'sub', text: negocio ? 'Nenhuma campanha cadastrada. Use "Nova campanha".' : 'Nenhuma campanha cadastrada pelo negócio ainda.' })));
  }
  for (const c of estado.campanhas) {
    const cb = el('input', { type: 'checkbox', value: c.id, 'aria-label': `Comparar ${c.nome}` });
    cb.addEventListener('change', atualizarBotaoComparar);
    const acoes = el('div', { class: 'acoes-linha' });
    const botao = (rotulo, classe, fn) => {
      const b = el('button', { type: 'button', class: classe, text: rotulo });
      b.addEventListener('click', fn);
      acoes.append(b);
    };
    botao('Ver', 'btn fino', () => verCampanha(c.id));
    if (negocio && c.status !== 'encerrada') {
      botao('Editar', 'btn fino', () => editarCampanha(c));
      if (c.status === 'ativa' || c.status === 'terminada') botao('Encerrar', 'btn fino pri', () => encerrarCampanha(c));
      botao('Apagar', 'link', () => apagarCampanha(c));
    }
    corpo.append(el('tr', {},
      el('td', {}, cb),
      el('td', {}, el('strong', { text: c.nome }), el('br'), el('span', { class: 'sub', text: `${c.etiqueta}${c.meta_conversao != null ? ` · meta ${pct(c.meta_conversao)}` : ''}` })),
      el('td', { text: ROTULO_CANAL[c.canal] ?? c.canal }),
      el('td', { class: 'sub', text: `${dataHora(c.inicio)} a ${dataHora(c.fim)}` }),
      el('td', {}, el('span', { class: `status ${c.status}`, text: ROTULO_STATUS[c.status] ?? c.status })),
      el('td', {}, acoes)));
  }
  atualizarBotaoComparar();
}

const selecionadas = () => $$('#tabela-campanhas input[type=checkbox]:checked').map((c) => c.value);
function atualizarBotaoComparar() {
  const n = selecionadas().length;
  $('#comparar-campanhas').disabled = n < 2 || n > 6;
}

$('#nova-campanha').addEventListener('click', () => {
  estado.editando = null;
  const f = $('#form-campanha');
  f.reset();
  $('#titulo-form-campanha').textContent = 'Nova campanha';
  const agora = new Date();
  f.inicio.value = paraLocal(agora.toISOString());
  f.fim.value = paraLocal(new Date(agora.getTime() + 7 * 86_400_000).toISOString());
  $('#erro-campanha').textContent = '';
  f.hidden = false;
  f.nome.focus();
});
$('#cancelar-campanha').addEventListener('click', () => { $('#form-campanha').hidden = true; });

function editarCampanha(c) {
  estado.editando = c.id;
  const f = $('#form-campanha');
  $('#titulo-form-campanha').textContent = `Editar ${c.nome}`;
  f.nome.value = c.nome;
  f.etiqueta.value = c.etiqueta;
  f.canal.value = c.canal;
  f.objetivo.value = c.objetivo ?? '';
  f.meta.value = c.meta_conversao != null ? String(Math.round(c.meta_conversao * 1000) / 10) : '';
  f.inicio.value = paraLocal(c.inicio);
  f.fim.value = paraLocal(c.fim);
  $('#erro-campanha').textContent = '';
  f.hidden = false;
  f.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('#form-campanha').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const meta = f.meta.value ? Math.round(Number(f.meta.value) * 10) / 1000 : null;
  const corpo = {
    nome: f.nome.value.trim(),
    etiqueta: f.etiqueta.value.trim(),
    jornada: estado.jornada,
    canal: f.canal.value,
    inicio: new Date(f.inicio.value).toISOString(),
    fim: new Date(f.fim.value).toISOString(),
    ...(f.objetivo.value.trim() ? { objetivo: f.objetivo.value.trim() } : {}),
    ...(meta != null ? { meta_conversao: meta } : {}),
  };
  try {
    await api(estado.editando ? `/api/campanhas/${encodeURIComponent(estado.editando)}` : '/api/campanhas', {
      method: estado.editando ? 'PUT' : 'POST', body: JSON.stringify(corpo),
    });
    f.hidden = true;
    carregarCampanhas();
    atualizarHistorico();
  } catch (e) {
    $('#erro-campanha').textContent = e.message;
  }
});

async function encerrarCampanha(c) {
  if (!confirm(`Encerrar "${c.nome}"? O resultado fica congelado num snapshot e a campanha não pode mais ser editada.`)) return;
  try {
    await api(`/api/campanhas/${encodeURIComponent(c.id)}/encerramento`, { method: 'POST' });
    await carregarCampanhas();
    atualizarHistorico();
    verCampanha(c.id);
  } catch (e) { alert(e.message); }
}

async function apagarCampanha(c) {
  if (!confirm(`Apagar "${c.nome}"? Não dá para desfazer.`)) return;
  await api(`/api/campanhas/${encodeURIComponent(c.id)}`, { method: 'DELETE' }).catch((e) => alert(e.message));
  $('#campanha-detalhe').replaceChildren();
  carregarCampanhas();
  atualizarHistorico();
}

function blocoBarras(titulo, linhas, { pior = null } = {}) {
  const caixa = el('div', { class: 'bloco' }, el('div', { class: 'sub', text: titulo }));
  const max = Math.max(...linhas.map((l) => l.valor ?? 0), 0) || 1;
  for (const l of linhas) {
    const barra = el('div', { class: 'barra' }, el('div', { class: l.rotulo === pior ? 'pior' : '', largura: `${Math.max(2, ((l.valor ?? 0) / max) * 100)}%` }));
    caixa.append(el('div', { class: 'linha' }, el('span', { text: l.rotulo }), barra, el('span', { class: 'num', text: l.texto })));
  }
  if (!linhas.length) caixa.append(el('div', { class: 'meta', text: 'Sem dados no período.' }));
  return caixa;
}
const mixParaLinhas = (mix) => mix.map((m) => ({ rotulo: m.valor, valor: m.fracao, texto: pct(m.fracao) }));

async function verCampanha(id) {
  if (estado.pagina !== 'historico') abrirPagina('historico');
  const area = $('#campanha-detalhe');
  area.replaceChildren(el('p', { class: 'carregando', text: 'Calculando o resultado da campanha…' }));
  let r;
  try { r = await api(`/api/campanhas/${encodeURIComponent(id)}`); } catch (e) {
    area.replaceChildren(el('p', { class: 'erro', text: e.message }));
    return;
  }
  const { campanha: c, visao: v, congelada } = r;
  const cartao = el('section', { class: 'card' },
    el('div', { class: 'linha-titulo sem-margem' },
      el('h2', { class: 'sem-margem', text: c.nome }),
      el('span', { class: `status ${c.status}`, text: ROTULO_STATUS[c.status] ?? c.status })),
    el('p', { class: 'sub', text: `${ROTULO_CANAL[c.canal] ?? c.canal} · ${c.etiqueta} · ${dataHora(v.janela.inicio)} a ${dataHora(v.janela.fim)} (${num(v.janela.horas, 1)} h)${c.objetivo ? ` · ${c.objetivo}` : ''}` }));
  if (congelada) cartao.append(el('div', { class: 'congelado', text: `Snapshot congelado em ${dataHora(v.congelado_em)}. Estes números não mudam mais, mesmo que os dados brutos expirem.` }));
  else cartao.append(el('div', { class: 'sub', text: 'Calculado agora a partir dos dados. Ao encerrar, o resultado fica congelado num snapshot.' }));
  if (!v.janela.cobertura_completa) cartao.append(el('div', { class: 'aviso', text: 'Parte do período já saiu da retenção dos dados brutos (72 h no laboratório). Encerre campanhas no fim para guardar o snapshot.' }));
  const k = (rotulo, valor) => el('div', { class: 'kpi' }, el('div', { class: 'sub', text: rotulo }), el('div', { class: 'valor', text: valor }));
  cartao.append(el('div', { class: 'kpis-campanha' },
    k('Sessões', num(v.sessoes)),
    k('Clientes que abriram o app', num(v.clientes_inicio)),
    k('Compras concluídas', num(v.compras)),
    k('Conversão da jornada', pct(v.conversao)),
    k('Meta', c.meta_conversao != null ? pct(c.meta_conversao) : '—'),
    k('Receita perdida (estimativa)', v.impacto ? reais(v.impacto.receita_perdida_brl) : '—')));
  if (v.sessoes == null) {
    cartao.append(el('div', { class: 'info', text: 'Ainda não há sessões com esta etiqueta no período. Confira se o app já envia a etiqueta da campanha.' }));
    area.replaceChildren(cartao);
    return;
  }
  const d = v.diagnostico;
  const tipo = d?.tipo ?? (v.causa_provavel ? 'tecnica' : 'sem_desvio');
  const classeCausa = { tecnica: 'causa', dado: 'causa dado', negocio: 'causa negocio' }[tipo] ?? 'causa sem';
  cartao.append(el('div', { class: classeCausa },
    el('strong', { text: d ? `${d.titulo}${d.confianca ? ` · confiança ${d.confianca}` : ''}` : v.causa_provavel ? 'Causa técnica provável' : 'Sem causa técnica aparente' }),
    el('div', { text: d?.texto ?? v.causa_provavel?.texto ?? 'As telas abriram dentro do normal no período.' })));
  // Funil: clientes por etapa, desistência por 100 e tempo de abertura (95%).
  const funil = el('div', { class: 'bloco' }, el('div', { class: 'sub', text: `Funil da campanha (o normal é abrir em até ${v.limite_abertura_segundos} s)` }));
  const maxF = Math.max(...v.funil.map((e) => e.clientes ?? 0), 0) || 1;
  for (const e of v.funil) {
    funil.append(el('div', { class: 'linha' }, el('span', { text: e.nome }),
      el('div', { class: 'barra' }, el('div', { class: e.lenta ? 'pior' : '', largura: `${Math.max(2, ((e.clientes ?? 0) / maxF) * 100)}%` })),
      el('span', { class: 'num', text: num(e.clientes) })));
    const partes = [];
    if (e.desistencia_por_100) partes.push(`${num(e.desistencia_por_100, 1)} de cada 100 desistiram esperando`);
    if (e.abertura_p95 != null) partes.push(`abre em ${num(e.abertura_p95, 1)} s`);
    if (partes.length) funil.append(el('div', { class: 'meta', text: partes.join(' · ') }));
  }
  cartao.append(funil);
  cartao.append(el('div', { class: 'mixes' },
    blocoBarras('Versão do app', mixParaLinhas(v.mix_versao), { pior: v.causa_provavel?.versao_mais_lenta }),
    blocoBarras('Sistema', mixParaLinhas(v.mix_sistema)),
    blocoBarras('Dia da semana', mixParaLinhas(v.mix_dia_semana))));
  area.replaceChildren(cartao);
  cartao.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('#comparar-campanhas').addEventListener('click', async () => {
  const area = $('#campanha-detalhe');
  area.replaceChildren(el('p', { class: 'carregando', text: 'Comparando campanhas…' }));
  let r;
  try { r = await api('/api/campanhas/comparacao', { method: 'POST', body: JSON.stringify({ ids: selecionadas() }) }); } catch (e) {
    area.replaceChildren(el('p', { class: 'erro', text: e.message }));
    return;
  }
  const cs = r.campanhas;
  const cartao = el('section', { class: 'card' }, el('h2', { text: 'Comparação de campanhas' }), el('p', { class: 'sub', text: r.nota }));
  // Tabela lado a lado; melhor e pior destacados quando a diferença é relevante.
  const tabela = el('table');
  tabela.append(el('thead', {}, el('tr', {}, el('th', { text: '' }), ...cs.map((c) => el('th', { class: 'num', text: c.nome })))));
  const corpo = el('tbody');
  const linha = (rotulo, valores, fmtV, bom) => {
    const validos = valores.filter((x) => x != null);
    const melhor = validos.length > 1 ? (bom === 'maior' ? Math.max(...validos) : Math.min(...validos)) : null;
    const pior = validos.length > 1 ? (bom === 'maior' ? Math.min(...validos) : Math.max(...validos)) : null;
    const relevante = !!bom && melhor != null && Math.abs(melhor - pior) > Math.abs(melhor) * 0.15;
    corpo.append(el('tr', {}, el('td', { text: rotulo }), ...valores.map((x) =>
      el('td', { class: `num ${relevante && x === pior ? 'pior' : ''} ${relevante && x === melhor ? 'melhor' : ''}`, text: fmtV(x) }))));
  };
  corpo.append(el('tr', {}, el('td', { text: 'Status' }), ...cs.map((c) => el('td', { class: 'num', text: `${ROTULO_STATUS[c.status] ?? c.status}${c.congelada ? ' (snapshot)' : ''}` }))));
  linha('Sessões', cs.map((c) => c.sessoes), (x) => num(x), null);
  linha('Conversão da jornada', cs.map((c) => c.conversao), pct, 'maior');
  linha('Crashes por mil sessões', cs.map((c) => c.crashes_por_mil_sessoes), (x) => num(x, 1), 'menor');
  for (const [i, etapa] of cs[0].funil.entries()) {
    linha(`${etapa.nome}: desistência por 100`, cs.map((c) => c.funil[i]?.desistencia_por_100 ?? null), (x) => num(x, 1), 'menor');
  }
  for (const [i, etapa] of cs[0].funil.entries()) {
    linha(`${etapa.nome}: abre em (95%)`, cs.map((c) => c.funil[i]?.abertura_p95 ?? null), seg, 'menor');
  }
  const mixTexto = (mix) => mix.slice(0, 3).map((m) => `${m.valor} ${pct(m.fracao)}`).join(', ') || '—';
  corpo.append(el('tr', {}, el('td', { text: 'Versões do app' }), ...cs.map((c) => el('td', { class: 'num', text: mixTexto(c.mix_versao) }))));
  corpo.append(el('tr', {}, el('td', { text: 'Sistema' }), ...cs.map((c) => el('td', { class: 'num', text: mixTexto(c.mix_sistema) }))));
  corpo.append(el('tr', {}, el('td', { text: 'Dia da semana' }), ...cs.map((c) => el('td', { class: 'num', text: mixTexto(c.mix_dia_semana) }))));
  tabela.append(corpo);
  cartao.append(el('div', { class: 'comparativo' }, tabela));
  cartao.append(el('div', { class: 'mixes' },
    blocoBarras('Conversão da jornada', cs.map((c) => ({ rotulo: c.nome, valor: c.conversao, texto: pct(c.conversao) })),
      { pior: cs.filter((c) => c.causa_tecnica)[0]?.nome })));
  const diag = el('div', { class: 'diagnosticos' });
  for (const c of cs) diag.append(el('div', { class: c.causa_tecnica ? 'causa' : 'causa sem' }, el('strong', { text: c.nome }), el('div', { text: c.diagnostico })));
  cartao.append(diag);
  area.replaceChildren(cartao);
  cartao.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

iniciar();
