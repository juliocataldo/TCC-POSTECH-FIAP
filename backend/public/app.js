// Front de negócio. Fala só com o backend (mesma origem). Sem innerHTML com dados:
// todo texto vindo da API entra via textContent, para não abrir brecha de XSS.
'use strict';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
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

const estado = { perfil: null, jornada: null, detalhe: null, escolhidos: [], filtros: {}, timer: null };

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
  $('#tela-painel').hidden = true;
  $('#sessao').hidden = true;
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
  $('#tela-painel').hidden = false;
  $('#area-tecnica').hidden = estado.perfil !== 'tecnico';
  if (estado.perfil === 'tecnico') carregarMetricasDisponiveis();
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
    area.append(svg('line', { x1: m.l, x2: W - m.r, y1: yy, y2: yy, stroke: '#e2e5ea' }));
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
