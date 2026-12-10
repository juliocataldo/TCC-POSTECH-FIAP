// Front de negócio. Fala só com o backend (mesma origem). Sem innerHTML com dados:
// todo texto vindo da API entra via textContent, para não abrir brecha de XSS.
'use strict';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    // Largura via CSSOM: a CSP bloqueia o atributo style inline.
    else if (k === 'largura') e.style.width = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const f of filhos) if (f != null) e.append(f);
  return e;
};
const svg = (tag, attrs = {}) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

const estado = { perfil: null, jornada: null, detalhe: null, escolhidos: [], filtros: {}, timer: null, conversa: null };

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

const fmt = (v, formato) => {
  if (v == null || Number.isNaN(v)) return '—';
  if (formato === 'percentual') return `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  if (formato === 'segundos') return `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;
  return Math.round(v).toLocaleString('pt-BR');
};

const consultaFiltros = () => {
  const p = new URLSearchParams({ periodo: $('#periodo').value });
  for (const [k, v] of Object.entries(estado.filtros)) if (v) p.set(k, v);
  return p;
};

// ---------- Sessão ----------
function mostrarLogin() {
  clearInterval(estado.timer);
  $('#tela-app').hidden = true;
  $('#sessao').hidden = true;
  // Ao sair, nada da conversa anterior fica na tela para o próximo perfil.
  estado.conversa = null;
  $('#boas-vindas').hidden = false;
  $('#conversa').replaceChildren($('#boas-vindas'));
  $('#lista-chats').replaceChildren();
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
  $('#sessao').hidden = false;
  $('#perfil-atual').textContent = estado.perfil === 'tecnico' ? 'Perfil técnico' : 'Perfil negócio';
  const jornadas = await api('/api/jornadas');
  estado.jornada = jornadas[0].id;
  await carregarDetalhe();
  $('#tela-app').hidden = false;
  // A tela inicial é o Painel; Chats e Perguntas ficam na barra lateral.
  abrirAba('painel');
  $('#area-tecnica').hidden = estado.perfil !== 'tecnico';
  if (estado.perfil === 'tecnico') carregarMetricasDisponiveis();
  carregarAssistente();
  carregarChats();
  await atualizar();
  clearInterval(estado.timer);
  estado.timer = setInterval(atualizar, 30_000);
}

async function carregarDetalhe() {
  const d = await api(`/api/jornadas/${encodeURIComponent(estado.jornada)}`);
  estado.detalhe = d;
  $('#nome-jornada').textContent = d.nome;
  $('#desc-jornada').textContent = d.descricao;
  $('#titulo-grafico').textContent = d.grafico_principal.titulo;
  const area = $('#filtros');
  area.replaceChildren();
  for (const f of d.filtros) {
    const sel = el('select', { 'data-filtro': f.id }, el('option', { value: '', text: 'Todos' }));
    for (const v of f.valores) sel.append(el('option', { value: v, text: v }));
    sel.value = estado.filtros[f.id] ?? '';
    sel.addEventListener('change', () => { estado.filtros[f.id] = sel.value; atualizar(); });
    area.append(el('label', {}, f.nome, sel));
  }
  estado.escolhidos = (await api(`/api/preferencias/${encodeURIComponent(estado.jornada)}`)).indicadores;
  montarEscolha();
}

$('#periodo').addEventListener('change', () => atualizar());

// ---------- Escolha de indicadores (self-service) ----------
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
  const ids = [...document.querySelectorAll('#lista-escolha input:checked')].map((c) => c.value);
  estado.escolhidos = (await api(`/api/preferencias/${encodeURIComponent(estado.jornada)}`, {
    method: 'PUT', body: JSON.stringify({ indicadores: ids }),
  })).indicadores;
  $('#escolha').hidden = true;
  atualizarCartoes();
});

// ---------- Atualização ----------
async function atualizar() {
  const tarefas = [atualizarAlertas(), atualizarCartoes(), atualizarGrafico(), atualizarFunil(), atualizarCusto()];
  if (estado.perfil === 'tecnico') tarefas.push(atualizarDiagnostico(), listarCadastrados());
  await Promise.allSettled(tarefas);
  $('#atualizado').textContent = `Atualizado às ${new Date().toLocaleTimeString('pt-BR')} · atualiza a cada 30 s`;
}

async function atualizarAlertas() {
  const p = consultaFiltros(); p.delete('periodo');
  const r = await api(`/api/jornadas/${estado.jornada}/alertas?${p}`);
  const caixa = $('#campanha-no-ar');
  caixa.hidden = !r.campanhas_no_ar.length;
  caixa.textContent = r.campanhas_no_ar.length ? `Campanha no ar agora: ${r.campanhas_no_ar.join(', ')}` : '';
  const area = $('#alertas');
  area.replaceChildren();
  if (!r.alertas.length) {
    area.append(el('div', { class: 'ok', text: `A jornada está saudável nos últimos ${r.janela}.` }));
    return;
  }
  for (const a of r.alertas) {
    const extra = r.campanhas_no_ar.length ? ' durante a campanha' : '';
    area.append(el('div', { class: 'alerta' },
      el('strong', { text: `Atenção: ${a.titulo.toLowerCase()}${extra}` }),
      el('div', { text: a.mensagem }),
      a.impacto ? el('div', { class: 'impacto', text: a.impacto }) : null,
      el('div', { class: 'sub', text: 'É uma causa técnica, não de campanha: o time técnico já pode ver o diagnóstico.' })));
  }
}

async function atualizarCartoes() {
  const area = $('#cartoes');
  const p = consultaFiltros();
  const dados = await Promise.all(estado.escolhidos.map((id) =>
    api(`/api/jornadas/${estado.jornada}/indicadores/${encodeURIComponent(id)}?${p}`).catch(() => null)));
  area.replaceChildren();
  dados.forEach((d, k) => {
    const meta = estado.detalhe.indicadores.find((i) => i.id === estado.escolhidos[k]);
    if (!d || !meta) return;
    const cartao = el('div', { class: 'indicador', title: meta.pergunta },
      el('div', { class: 'nome' }, meta.nome, meta.origem === 'cadastrado' ? el('span', { class: 'novo', text: 'novo' }) : null),
      el('div', { class: 'valor', text: fmt(d.valor, d.formato) }));
    cartao.append(sparkline(d.serie, d.bom_quando));
    area.append(cartao);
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
  const piorou = bomQuando === 'maior' ? ultimo < primeiro * 0.8 : ultimo > primeiro * 1.25;
  s.append(svg('polyline', { points: pts.map(([t, v]) => `${x(t)},${y(v)}`).join(' '), fill: 'none', stroke: piorou ? '#d6453d' : '#2f6fdb', 'stroke-width': 2 }));
  return s;
}

async function atualizarGrafico() {
  const g = estado.detalhe.grafico_principal;
  const p = consultaFiltros();
  const [esq, dir] = await Promise.all([
    api(`/api/jornadas/${estado.jornada}/indicadores/${g.esquerda}?${p}`),
    api(`/api/jornadas/${estado.jornada}/indicadores/${g.direita}?${p}`),
  ]);
  const W = 1100, H = 280, m = { l: 50, r: 55, t: 10, b: 28 };
  const area = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': g.titulo });
  const todos = [...esq.serie, ...dir.serie].map((p) => p[0]);
  if (!todos.length) { $('#grafico').replaceChildren(el('p', { class: 'sub', text: 'Sem dados no período.' })); return; }
  const t0 = Math.min(...todos), t1 = Math.max(...todos);
  const maxDir = Math.max(60, ...dir.serie.map((p) => p[1] ?? 0));
  const x = (t) => m.l + ((t - t0) / (t1 - t0 || 1)) * (W - m.l - m.r);
  const yE = (v) => H - m.b - v * (H - m.t - m.b);
  const yD = (v) => H - m.b - (v / maxDir) * (H - m.t - m.b);
  for (let k = 0; k <= 4; k++) {
    const yy = yE(k / 4);
    area.append(svg('line', { x1: m.l, x2: W - m.r, y1: yy, y2: yy, stroke: '#8894a0', 'stroke-opacity': 0.3 }));
    const te = svg('text', { x: m.l - 8, y: yy + 4, 'text-anchor': 'end' }); te.textContent = `${k * 25}%`; area.append(te);
    const td = svg('text', { x: W - m.r + 8, y: yy + 4 }); td.textContent = `${Math.round((maxDir * k) / 4)} s`; area.append(td);
  }
  for (let k = 0; k <= 6; k++) {
    const t = t0 + ((t1 - t0) * k) / 6;
    const tx = svg('text', { x: x(t), y: H - 8, 'text-anchor': 'middle' });
    tx.textContent = new Date(t * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    area.append(tx);
  }
  const linha = (serie, y, cor) => {
    const segs = []; let atual = [];
    for (const [t, v] of serie) { if (v == null) { if (atual.length) segs.push(atual); atual = []; } else atual.push(`${x(t)},${y(v)}`); }
    if (atual.length) segs.push(atual);
    for (const sgm of segs) area.append(svg('polyline', { points: sgm.join(' '), fill: 'none', stroke: cor, 'stroke-width': 2.5 }));
  };
  linha(esq.serie, (v) => yE(Math.min(Math.max(v, 0), 1)), '#2f6fdb');
  linha(dir.serie, yD, '#d6453d');
  $('#grafico').replaceChildren(area);
  $('#legenda-grafico').replaceChildren(
    el('span', { class: 'azul', text: `${esq.nome} (eixo esquerdo)` }),
    el('span', { class: 'vermelho', text: `${dir.nome} (eixo direito)` }));
  document.querySelector('#legenda-grafico .azul').style.color = '#2f6fdb';
  document.querySelector('#legenda-grafico .vermelho').style.color = '#d6453d';
}

async function atualizarFunil() {
  const r = await api(`/api/jornadas/${estado.jornada}/funil?${consultaFiltros()}`);
  const topo = r.etapas[0]?.clientes || 1;
  const area = $('#funil');
  area.replaceChildren(el('div', { class: 'etapa sub' }, el('span', { text: 'Etapa' }), el('span', { text: '' }),
    el('span', { class: 'num', text: 'Viram a tela' }), el('span', { class: 'num', text: 'Desistiram esperando' }), el('span', { class: 'num', text: 'Abre em' })));
  for (const e of r.etapas) {
    const barra = el('div'); barra.style.width = `${Math.max(1, ((e.clientes ?? 0) / topo) * 100)}%`;
    const t = e.abertura_p95_segundos;
    const classe = t == null ? '' : t > 10 ? 'ruim' : t > r.limite_abertura_segundos ? 'medio' : 'bom';
    area.append(el('div', { class: 'etapa' },
      el('span', { text: e.nome }),
      el('div', { class: 'barra' }, barra),
      el('span', { class: 'num', text: fmt(e.clientes, 'numero') }),
      el('span', { class: 'perdidos', text: e.desistiram_esperando ? `${fmt(e.desistiram_esperando, 'numero')} clientes` : '' }),
      el('span', { class: `tempo ${classe}`, text: fmt(t, 'segundos') })));
  }
}

async function atualizarCusto() {
  const r = await api(`/api/jornadas/${estado.jornada}/custo?periodo=${$('#periodo').value}`);
  const tabela = el('table', {}, el('tr', {}, el('th', { text: 'Sinal' }), el('th', { class: 'num', text: 'No período' }),
    el('th', { class: 'num', text: 'Projeção/mês' }), el('th', { class: 'num', text: 'Custo estimado/mês' })));
  for (const i of r.itens) {
    tabela.append(el('tr', {}, el('td', { text: i.sinal }), el('td', { class: 'num', text: fmt(i.volume_periodo, 'numero') }),
      el('td', { class: 'num', text: fmt(i.projecao_mes, 'numero') }), el('td', { class: 'num', text: `US$ ${i.custo_mes_usd.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` })));
  }
  tabela.append(el('tr', {}, el('th', { text: 'Total' }), el('td'), el('td'), el('th', { class: 'num', text: `US$ ${r.total_mes_usd.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` })));
  $('#custo').replaceChildren(tabela, el('p', { class: 'sub', text: r.observacao }));
}

// ---------- Área técnica ----------
async function atualizarDiagnostico() {
  const r = await api(`/api/jornadas/${estado.jornada}/diagnostico?periodo=${$('#periodo').value}`);
  const tabela = el('table', {}, el('tr', {}, el('th', { text: 'Rota do backend' }), el('th', { class: 'num', text: 'Chamadas lentas (amostra)' }), el('th', { class: 'num', text: 'Pior tempo' })));
  for (const x of r.chamadas_lentas_por_rota) {
    tabela.append(el('tr', {}, el('td', {}, el('code', { text: x.rota })), el('td', { class: 'num', text: fmt(x.chamadas_amostradas, 'numero') }), el('td', { class: 'num', text: fmt(x.pior_segundos, 'segundos') })));
  }
  if (!r.chamadas_lentas_por_rota.length) tabela.append(el('tr', {}, el('td', { text: 'Nenhuma chamada acima de 5 s no período.' })));
  const logs = el('p', { text: `Logs no período: ${fmt(r.eventos_de_log.crashes, 'numero')} crashes do app e ${fmt(r.eventos_de_log.consultas_lentas, 'numero')} avisos de consulta lenta no banco.` });
  $('#diagnostico').replaceChildren(tabela, logs, el('p', { class: 'sub', text: r.observacao }));
}

async function carregarMetricasDisponiveis() {
  const r = await api('/api/catalogo/metricas');
  $('#metricas-disponiveis').replaceChildren(...r.metricas.flatMap((m, k) => [k ? ', ' : '', el('code', { text: m })]));
  const ta = document.querySelector('#form-indicador textarea');
  if (!ta.value) ta.value = 'sum(increase(app_crash_total{os="android", {{filtros}}}[{{periodo}}]))';
}

function dadosIndicador() {
  return Object.fromEntries(new FormData($('#form-indicador')));
}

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
  const tabela = el('table', {}, el('tr', {}, el('th', { text: 'Indicador cadastrado' }), el('th', { text: 'Consulta' }), el('th')));
  for (const i of cad) {
    const rem = el('button', { class: 'secundario', text: 'Remover' });
    rem.addEventListener('click', async () => {
      await api(`/api/catalogo/jornadas/${estado.jornada}/indicadores/${encodeURIComponent(i.id)}`, { method: 'DELETE' });
      await carregarDetalhe(); listarCadastrados();
    });
    tabela.append(el('tr', {}, el('td', { text: i.nome }), el('td', {}, el('code', { text: i.consulta })), el('td', {}, rem)));
  }
  area.append(el('h2', { text: 'Indicadores cadastrados pela interface' }), tabela);
}

iniciar();

// ---------- Layout: abas, tema, painéis recolhíveis ----------
// Preferências de interface (sem dado sensível) ficam no localStorage do navegador.
function aplicarTema(tema) {
  document.documentElement.dataset.tema = tema;
  localStorage.setItem('tema', tema);
}
aplicarTema(localStorage.getItem('tema') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro'));
$('#alternar-tema').addEventListener('click', () => aplicarTema(document.documentElement.dataset.tema === 'escuro' ? 'claro' : 'escuro'));
$('#alternar-lateral').addEventListener('click', () => $('#tela-app').classList.toggle('sem-lateral'));
$('#alternar-transparencia').addEventListener('click', () => $('#tela-app').classList.toggle('sem-transp'));
$('#fechar-transparencia').addEventListener('click', () => $('#tela-app').classList.add('sem-transp'));

function abrirAba(aba) {
  for (const b of document.querySelectorAll('.abas button')) b.classList.toggle('ativa', b.dataset.aba === aba);
  for (const nome of ['chats', 'painel', 'perguntas', 'campanhas']) $(`#aba-${nome}`).hidden = nome !== aba;
  const painel = aba === 'painel';
  const campanhas = aba === 'campanhas';
  $('#tela-painel').hidden = !painel;
  $('#vista-campanhas').hidden = !campanhas;
  $('#vista-chat').hidden = painel || campanhas;
  // Painel e Campanhas usam a largura toda (a transparência técnica descreve respostas do chat).
  $('#tela-app').classList.toggle('modo-painel', painel || campanhas);
  $('#tela-app').classList.toggle('modo-campanhas', campanhas);
  if (campanhas) carregarCampanhas();
}
for (const b of document.querySelectorAll('.abas button')) b.addEventListener('click', () => abrirAba(b.dataset.aba));
for (const b of document.querySelectorAll('[data-ir]')) {
  b.addEventListener('click', () => $(`#${b.dataset.ir}`).scrollIntoView({ behavior: 'smooth', block: 'center' }));
}

// ---------- Assistente ----------
async function carregarAssistente() {
  const e = await api(`/api/assistente?jornada=${encodeURIComponent(estado.jornada)}`).catch(() => null);
  const ligado = !!e?.ligado;
  $('#assistente-estado').textContent = ligado ? `IA: ${e.provedor} · ${e.modelo}` : 'IA desligada';
  $('#assistente-estado').title = ligado ? 'Provedor e modelo de IA configurados no .env' : 'Configure LLM_PROVEDOR no .env';
  $('#pergunta').disabled = !ligado;
  $('#enviar-pergunta').disabled = !ligado;
  const iniciais = $('#assistente-iniciais');
  iniciais.replaceChildren();
  if (ligado) for (const q of e.perguntas_iniciais ?? []) iniciais.append(chipPergunta(q));
  // Aba Perguntas: as sugeridas e a pergunta de negócio de cada indicador do catálogo.
  const lista = $('#lista-perguntas');
  lista.replaceChildren();
  const itens = [...(e?.perguntas_iniciais ?? []).map((p) => ({ pergunta: p, indicador: 'Sugerida' })), ...(e?.perguntas_catalogo ?? [])];
  for (const it of itens) {
    const b = el('button', { type: 'button', class: 'item' }, el('span', { text: it.pergunta }), el('span', { class: 'sub', text: it.indicador }));
    b.disabled = !ligado;
    b.addEventListener('click', () => { abrirAba('chats'); $('#pergunta').value = it.pergunta; perguntar(); });
    lista.append(el('li', {}, b));
  }
}

function chipPergunta(texto) {
  const b = el('button', { type: 'button', class: 'chip', text: texto });
  b.addEventListener('click', () => { $('#pergunta').value = texto; perguntar(); });
  return b;
}

$('#form-pergunta').addEventListener('submit', (ev) => { ev.preventDefault(); perguntar(); });

const hora = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const dataCurta = (iso) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? hora(iso) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
};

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
  const erro = $('#assistente-erro');
  erro.hidden = true;
  $('#enviar-pergunta').disabled = true;
  $('#boas-vindas').hidden = true;
  const conversa = $('#conversa');
  const eco = balaoPergunta(texto, new Date().toISOString());
  const espera = el('div', { class: 'resposta carregando', text: 'Consultando o catálogo…' });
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
  const c = el('div', { class: 'resposta', tabindex: '0', title: 'Clique para ver a transparência técnica desta resposta' });
  const corpo = el('div', { class: 'corpo' });
  const lado = el('div');
  if (r.destaque) {
    lado.append(el('div', { class: 'numero' },
      el('div', { class: 'sub', text: r.destaque.nome }),
      el('div', { class: 'valor', text: r.destaque.valor_formatado }),
      r.grafico ? sparkline(r.grafico.serie, null) : null,
      el('div', { class: 'sub', text: `período: ${r.destaque.periodo}` })));
  }
  const principal = el('div');
  principal.append(el('p', { class: 'texto', text: r.texto }));
  for (const comp of r.comparacoes ?? []) principal.append(blocoComparacao(comp));
  if (r.funil) principal.append(blocoFunil(r.funil));
  if (r.sem_dados && /\d/.test(r.texto)) principal.append(el('div', { class: 'aviso', text: 'Esta resposta não veio de nenhuma consulta aos dados. Não use números dela sem conferir no painel.' }));
  if (r.sugestoes?.length) {
    const chips = el('div', { class: 'chips' });
    for (const s of r.sugestoes) chips.append(chipPergunta(s));
    principal.append(el('div', { class: 'sub', text: 'Perguntas relacionadas:' }), chips);
  }
  if (lado.childElementCount) corpo.append(lado); else corpo.classList.add('so-texto');
  corpo.append(principal);
  c.append(corpo);
  const fontes = r.fontes?.length ? `Consultou: ${r.fontes.join(', ')}` : 'Não consultou dados';
  c.append(el('div', { class: 'meta', text: `${fontes} · ${hora(r.gerada_em)}${r.em_cache ? ' · resposta em cache' : ''} · gerada por IA a partir do catálogo` }));
  const avaliar = el('div', { class: 'avaliar' }, el('span', { text: 'A resposta ajudou?' }));
  for (const [rotulo, util] of [['Sim', true], ['Não', false]]) {
    const b = el('button', { type: 'button', class: 'secundario', text: rotulo });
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
    const tempo = e.abertura_p95 == null ? '' : ` · abre em ${fmt(e.abertura_p95, 'segundos')}`;
    caixa.append(el('div', { class: 'linha' }, el('span', { text: e.etapa }), barra, el('span', { class: 'num', text: fmt(e.clientes, 'numero') })));
    if (e.desistiram) caixa.append(el('div', { class: 'meta', text: `${fmt(e.desistiram, 'numero')} desistiram esperando${tempo}` }));
  }
  return caixa;
}

// ---------- Transparência técnica ----------
function selecionarResposta(cartao, r) {
  for (const c of document.querySelectorAll('#conversa .resposta.selecionada')) c.classList.remove('selecionada');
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
  if (!t.indicadores.length) inds.append(el('li', { class: 'sub', text: 'Nenhum indicador consultado.' }));

  const consultas = $('#transp-consultas');
  consultas.replaceChildren();
  for (const ch of t.chamadas) {
    const args = Object.entries(ch.args).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
    const bloco = el('div', { class: 'transp-chamada' },
      el('div', { class: 'titulo' }, el('strong', { text: ch.descricao }), el('span', { class: 'sub', text: ` · ${ms(ch.ms)}${ch.erro ? ' · recusada' : ''}` })),
      el('div', { class: 'sub', text: `ferramenta ${ch.ferramenta}${args ? ` (${args})` : ''}` }));
    for (const q of ch.consultas) {
      bloco.append(el('div', { class: 'sub', text: `${q.fonte} · ${q.linguagem} ${q.tipo} · ${q.series} série(s) · ${ms(q.ms)}` }), el('pre', { text: q.consulta }));
    }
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
    ['Séries retornadas', String(t.series_retornadas)],
    ['Tipo de gráfico', t.tipo_grafico],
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
      el('span', { class: 'titulo-chat', text: c.titulo }),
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
  abrirAba('chats');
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
  carregarChats();
}

function novoChat() {
  estado.conversa = null;
  $('#conversa').replaceChildren($('#boas-vindas'));
  $('#boas-vindas').hidden = false;
  $('#assistente-erro').hidden = true;
  mostrarTransparencia({});
  abrirAba('chats');
  carregarChats();
  $('#pergunta').focus();
}
$('#novo-chat').addEventListener('click', novoChat);

$('#apagar-chats').addEventListener('click', async () => {
  if (!confirm('Apagar todo o seu histórico de conversas? Não dá para desfazer.')) return;
  await api('/api/assistente/conversas', { method: 'DELETE' }).catch(() => null);
  novoChat();
});

// ---------- Campanhas ----------
// Só o perfil de negócio vê os botões de escrita; o servidor também recusa (403) para o técnico.
const ROTULO_CANAL = { push: 'Push', email: 'E-mail', redes_sociais: 'Redes sociais', midia_paga: 'Mídia paga', crm: 'CRM', parceiros: 'Parceiros', outro: 'Outro' };
const ROTULO_STATUS = { planejada: 'planejada', ativa: 'no ar', terminada: 'terminou, falta encerrar', encerrada: 'encerrada' };
const dataHora = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const pct = (v) => (v == null ? '—' : `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
const num = (v, casas = 0) => (v == null ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: casas }));
// datetime-local trabalha no horário local; a API recebe ISO em UTC.
const paraLocal = (iso) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
estado.campanhas = [];
estado.editando = null;

async function carregarCampanhas() {
  const negocio = estado.perfil === 'negocio';
  $('#nova-campanha').hidden = !negocio;
  let r;
  try {
    r = await api(`/api/campanhas?jornada=${encodeURIComponent(estado.jornada)}`);
  } catch (e) {
    $('#erro-campanhas').textContent = e.message;
    $('#erro-campanhas').hidden = false;
    return;
  }
  $('#erro-campanhas').hidden = true;
  estado.campanhas = r.campanhas;
  const sel = $('#canal-campanha');
  if (!sel.childElementCount) for (const c of r.canais) sel.append(el('option', { value: c, text: ROTULO_CANAL[c] ?? c }));
  // Sugestões de etiqueta: valores de origem que o app já envia (filtro "campanha" do catálogo).
  const lista = $('#etiquetas-vistas');
  lista.replaceChildren();
  for (const v of estado.detalhe.filtros.find((f) => f.id === 'campanha')?.valores ?? []) if (v.startsWith('campanha_')) lista.append(el('option', { value: v }));

  const corpo = $('#tabela-campanhas');
  corpo.replaceChildren();
  const lateral = $('#lista-campanhas-lateral');
  lateral.replaceChildren();
  if (!r.campanhas.length) {
    corpo.append(el('tr', {}, el('td', { colspan: '6', class: 'sub', text: negocio ? 'Nenhuma campanha cadastrada. Use "Nova campanha".' : 'Nenhuma campanha cadastrada pelo negócio ainda.' })));
  }
  for (const c of r.campanhas) {
    const cb = el('input', { type: 'checkbox', value: c.id, 'aria-label': `Comparar ${c.nome}` });
    cb.addEventListener('change', atualizarBotaoComparar);
    const acoes = el('div', { class: 'acoes-linha' });
    const botao = (rotulo, classe, fn) => {
      const b = el('button', { type: 'button', class: classe, text: rotulo });
      b.addEventListener('click', fn);
      acoes.append(b);
    };
    botao('Ver', 'secundario', () => verCampanha(c.id));
    if (negocio && c.status !== 'encerrada') {
      botao('Editar', 'secundario', () => editarCampanha(c));
      if (c.status === 'ativa' || c.status === 'terminada') botao('Encerrar', '', () => encerrarCampanha(c));
      botao('Apagar', 'link', () => apagarCampanha(c));
    }
    corpo.append(el('tr', {},
      el('td', {}, cb),
      el('td', {}, el('strong', { text: c.nome }), el('br'), el('span', { class: 'sub', text: c.etiqueta })),
      el('td', { text: ROTULO_CANAL[c.canal] ?? c.canal }),
      el('td', { class: 'sub', text: `${dataHora(c.inicio)} a ${dataHora(c.fim)}` }),
      el('td', {}, el('span', { class: `status ${c.status}`, text: ROTULO_STATUS[c.status] ?? c.status })),
      el('td', {}, acoes)));
    const item = el('button', { type: 'button', class: 'item' }, el('span', { class: 'titulo-chat', text: c.nome }), el('span', { class: 'sub', text: ROTULO_STATUS[c.status] ?? c.status }));
    item.addEventListener('click', () => verCampanha(c.id));
    lateral.append(el('li', {}, item));
  }
  atualizarBotaoComparar();
}

function selecionadas() {
  return [...document.querySelectorAll('#tabela-campanhas input[type=checkbox]:checked')].map((c) => c.value);
}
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
  f.inicio.value = paraLocal(c.inicio);
  f.fim.value = paraLocal(c.fim);
  $('#erro-campanha').textContent = '';
  f.hidden = false;
  f.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('#form-campanha').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const corpo = {
    nome: f.nome.value.trim(),
    etiqueta: f.etiqueta.value.trim(),
    jornada: estado.jornada,
    canal: f.canal.value,
    inicio: new Date(f.inicio.value).toISOString(),
    fim: new Date(f.fim.value).toISOString(),
    ...(f.objetivo.value.trim() ? { objetivo: f.objetivo.value.trim() } : {}),
  };
  try {
    await api(estado.editando ? `/api/campanhas/${encodeURIComponent(estado.editando)}` : '/api/campanhas', {
      method: estado.editando ? 'PUT' : 'POST', body: JSON.stringify(corpo),
    });
    f.hidden = true;
    carregarCampanhas();
  } catch (e) {
    $('#erro-campanha').textContent = e.message;
  }
});

async function encerrarCampanha(c) {
  if (!confirm(`Encerrar "${c.nome}"? O resultado fica congelado num snapshot e a campanha não pode mais ser editada.`)) return;
  try {
    await api(`/api/campanhas/${encodeURIComponent(c.id)}/encerramento`, { method: 'POST' });
    await carregarCampanhas();
    verCampanha(c.id);
  } catch (e) { alert(e.message); }
}

async function apagarCampanha(c) {
  if (!confirm(`Apagar "${c.nome}"? Não dá para desfazer.`)) return;
  await api(`/api/campanhas/${encodeURIComponent(c.id)}`, { method: 'DELETE' }).catch((e) => alert(e.message));
  $('#campanha-detalhe').replaceChildren();
  carregarCampanhas();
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
  abrirAba('campanhas');
  const area = $('#campanha-detalhe');
  area.replaceChildren(el('p', { class: 'carregando', text: 'Calculando o resultado da campanha…' }));
  let r;
  try { r = await api(`/api/campanhas/${encodeURIComponent(id)}`); } catch (e) {
    area.replaceChildren(el('p', { class: 'erro', text: e.message }));
    return;
  }
  const { campanha: c, visao: v, congelada } = r;
  const cartao = el('section', { class: 'cartao' },
    el('div', { class: 'linha-titulo sem-margem' },
      el('h2', { class: 'sem-margem', text: c.nome }),
      el('span', { class: `status ${c.status}`, text: ROTULO_STATUS[c.status] ?? c.status })),
    el('p', { class: 'sub', text: `${ROTULO_CANAL[c.canal] ?? c.canal} · ${c.etiqueta} · ${dataHora(v.janela.inicio)} a ${dataHora(v.janela.fim)} (${num(v.janela.horas, 1)} h)${c.objetivo ? ` · ${c.objetivo}` : ''}` }));
  if (congelada) cartao.append(el('div', { class: 'congelado', text: `Snapshot congelado em ${dataHora(v.congelado_em)}. Estes números não mudam mais, mesmo que os dados brutos expirem.` }));
  else cartao.append(el('div', { class: 'sub', text: 'Calculado agora a partir dos dados. Ao encerrar, o resultado fica congelado num snapshot.' }));
  if (!v.janela.cobertura_completa) cartao.append(el('div', { class: 'aviso', text: 'Parte do período já saiu da retenção dos dados brutos (72 h no laboratório). Encerre campanhas no fim para guardar o snapshot.' }));
  const kpi = (rotulo, valor) => el('div', { class: 'kpi' }, el('div', { class: 'sub', text: rotulo }), el('div', { class: 'valor', text: valor }));
  cartao.append(el('div', { class: 'kpis' },
    kpi('Sessões', num(v.sessoes)),
    kpi('Clientes que abriram o app', num(v.clientes_inicio)),
    kpi('Compras concluídas', num(v.compras)),
    kpi('Conversão da jornada', pct(v.conversao)),
    kpi('Crashes por mil sessões', num(v.crashes_por_mil_sessoes, 1))));
  const causa = v.causa_provavel;
  if (v.sessoes == null) {
    cartao.append(el('div', { class: 'info', text: 'Ainda não há sessões com esta etiqueta no período. Confira se o app já envia a etiqueta da campanha.' }));
    area.replaceChildren(cartao);
    return;
  }
  cartao.append(causa
    ? el('div', { class: 'causa' }, el('strong', { text: 'Causa técnica provável' }), el('div', { text: causa.texto }))
    : el('div', { class: 'causa sem' }, el('strong', { text: 'Sem causa técnica aparente' }), el('div', { text: 'As telas abriram dentro do normal no período.' })));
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
    blocoBarras('Versão do app', mixParaLinhas(v.mix_versao), { pior: causa?.versao_mais_lenta }),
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
  const cartao = el('section', { class: 'cartao' }, el('h2', { text: 'Comparação de campanhas' }), el('p', { class: 'sub', text: r.nota }));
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
  linha('Status', cs.map((c) => null), () => '', null);
  corpo.lastChild.replaceChildren(el('td', { text: 'Status' }), ...cs.map((c) => el('td', { class: 'num', text: `${ROTULO_STATUS[c.status] ?? c.status}${c.congelada ? ' (snapshot)' : ''}` })));
  linha('Sessões', cs.map((c) => c.sessoes), (x) => num(x), null);
  linha('Conversão da jornada', cs.map((c) => c.conversao), pct, 'maior');
  linha('Crashes por mil sessões', cs.map((c) => c.crashes_por_mil_sessoes), (x) => num(x, 1), 'menor');
  for (const [k, etapa] of cs[0].funil.entries()) {
    linha(`${etapa.nome}: desistência por 100`, cs.map((c) => c.funil[k]?.desistencia_por_100 ?? null), (x) => num(x, 1), 'menor');
  }
  for (const [k, etapa] of cs[0].funil.entries()) {
    linha(`${etapa.nome}: abre em (95%)`, cs.map((c) => c.funil[k]?.abertura_p95 ?? null), (x) => (x == null ? '—' : `${num(x, 1)} s`), 'menor');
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
