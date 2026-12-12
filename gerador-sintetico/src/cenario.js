// Cenário da prova retroativa e das histórias da Torre de Controle (v2.1).
// Todos os números são SINTÉTICOS e ajustáveis. Eles reproduzem o formato do caso real
// (uma tela de ~40 s), não os valores reais.

export const CENARIO = {
  jornada: 'campanha-app-varejo',
  fracaoAndroid: 0.62,
  etapaProblema: '3_tela_simulacao',
  ttfdLentoMediana: 30, // segundos: a "tela de 33 s" do protótipo (p95 fica perto de 40 s)
  pacienciaMediaSegundos: 15, // quanto, em média, o cliente espera uma tela carregar
  etapas: [
    { id: '1_abertura_app', intencao: 1, ttfdMediana: 1.4, tempoNaTela: 4, crash: 0.002 },
    { id: '2_tela_oferta', intencao: 0.9, ttfdMediana: 1.2, tempoNaTela: 8, crash: 0.002, rota: { normal: '/v1/ofertas', lenta: '/v1/ofertas' } },
    {
      id: '3_tela_simulacao',
      intencao: 0.82,
      ttfdMediana: 1.5,
      tempoNaTela: 25,
      crash: 0.003,
      rota: { normal: '/v1/ofertas/{id}/simulacao', lenta: '/v2/ofertas/{id}/simulacao' },
    },
    { id: '4_cadastro', intencao: 0.62, ttfdMediana: 1.3, tempoNaTela: 40, crash: 0.002, rota: { normal: '/v1/cadastro', lenta: '/v1/cadastro' } },
    { id: '5_compra', intencao: 0.6, ttfdMediana: 1.1, tempoNaTela: 5, crash: 0.001, rota: { normal: '/v1/pedidos', lenta: '/v1/pedidos' } },
  ],
  // Jornadas curtas que aparecem na visão geral (F1). Cada uma tem início, sucesso e erros.
  jornadasCurtas: [
    { id: 'login', inicio: 'login_1_tentativa', fim: 'login_2_entrou', porSessao: 0.6, sucesso: 0.95, erro: 0.01 },
    { id: 'cadastro-cliente', inicio: 'cadastro_1_inicio', fim: 'cadastro_2_concluido', porSessao: 0.12, sucesso: 0.57, erro: 0.004 },
    { id: 'pagamento', inicio: 'pagamento_1_inicio', fim: 'pagamento_2_aprovado', porSessao: 0.15, sucesso: 0.86, erro: 0.003 },
  ],
  // Probabilidade de cada evento de rastreamento por sessão (a referência é o que o backend registrou).
  rastreamento: { instalacao: 0.05, desinstalacao: 0.02 },
  // Canais de disparo: mensagens enviadas por sessão e taxa normal de entrega.
  canais: {
    email: { porSessao: 0.5, entrega: 0.98 },
    push: { porSessao: 0.8, entrega: 0.96 },
    sms: { porSessao: 0.1, entrega: 0.99 },
  },
};

// Comportamento próprio de cada campanha, além do que a fase define.
export const CAMPANHAS = {
  // Dado quebrado (F11): o SDK deixa de enviar parte das desinstalações. A campanha parece reter mais.
  campanha_reativacao_dezembro: { canal: 'email', rastreamentoRecebido: { desinstalacao: 0.58 }, desinstalacao: 0.08 },
  // Causa de negócio: a oferta foi trocada e menos gente pede a simulação. O app está normal.
  campanha_indique_ganhe: { canal: 'push', intencao: { '3_tela_simulacao': 0.55 } },
};

// Um ciclo se repete a cada CICLO_MINUTOS e comprime "um dia" de campanhas:
//  0%-10%   antes       : tráfego orgânico; entrega de e-mails de boleto cai para ~81% (canal)
//  10%-40%  verão       : campanha_verao (x3) e reativação de dezembro no ar; versão Android 4.12 publicada
//                         e a tela de simulação passa a chamar um endpoint sem índice (~33 s no Android 4.12);
//                         o login fica com erros 3 vezes acima do normal
//  40%-50%  correção    : hotfix 4.12.1; quem ainda está na 4.12 continua com a tela lenta
//  50%-65%  dia das mães: campanha_dia_das_maes e indique e ganhe (oferta trocada: causa de negócio)
//  65%-100% black friday: campanha_black_friday (x3,5, mais iOS) e indique e ganhe; jornada saudável
const FASES = [
  {
    id: 'antes',
    ate: 0.1,
    descricao: 'tráfego orgânico, jornada saudável, entrega de e-mail de boleto em queda',
    campanhas: [],
    multiplicadorTrafego: 1,
    versoes: { android: ['4.11', '4.11', '4.11', '4.10'], ios: ['7.3', '7.3', '7.2'] },
    versoesLentas: [],
    canais: { email: 0.81 },
  },
  {
    id: 'campanha_verao',
    ate: 0.4,
    descricao: 'campanha de verão e reativação no ar; Android 4.12 publicada com a tela de simulação lenta',
    campanhas: [{ id: 'campanha_verao', fracao: 0.6 }, { id: 'campanha_reativacao_dezembro', fracao: 0.12 }],
    multiplicadorTrafego: 3,
    versoes: { android: ['4.12', '4.12', '4.12', '4.12', '4.11'], ios: ['7.3', '7.3', '7.3', '7.2'] },
    versoesLentas: ['4.12'],
    login: { sucesso: 0.91, erro: 0.03 },
  },
  {
    id: 'correcao',
    ate: 0.5,
    descricao: 'hotfix 4.12.1 publicado; tela de simulação volta ao normal para quem atualiza',
    campanhas: [{ id: 'campanha_verao', fracao: 0.6 }, { id: 'campanha_reativacao_dezembro', fracao: 0.12 }],
    multiplicadorTrafego: 3,
    versoes: { android: ['4.12.1', '4.12.1', '4.12.1', '4.12', '4.11'], ios: ['7.3', '7.3', '7.3', '7.2'] },
    versoesLentas: ['4.12'],
  },
  {
    id: 'campanha_dia_das_maes',
    ate: 0.65,
    descricao: 'campanha de Dia das Mães e indique e ganhe (oferta trocada); app saudável',
    campanhas: [{ id: 'campanha_dia_das_maes', fracao: 0.45 }, { id: 'campanha_indique_ganhe', fracao: 0.2 }],
    multiplicadorTrafego: 2,
    versoes: { android: ['4.12.1', '4.12.1', '4.12.1', '4.11'], ios: ['7.3', '7.3', '7.3', '7.2'] },
    versoesLentas: [],
  },
  {
    id: 'campanha_black_friday',
    ate: 1,
    descricao: 'campanha de Black Friday (mais clientes iOS) e indique e ganhe; app saudável',
    campanhas: [{ id: 'campanha_black_friday', fracao: 0.6 }, { id: 'campanha_indique_ganhe', fracao: 0.15 }],
    multiplicadorTrafego: 3.5,
    fracaoAndroid: 0.5,
    versoes: { android: ['4.12.1', '4.12.1', '4.12.1', '4.12.1', '4.11'], ios: ['7.3', '7.3', '7.3', '7.2'] },
    versoesLentas: [],
  },
];

export function fasePara(decorridoMs, cicloMinutos) {
  const posicao = (decorridoMs / (cicloMinutos * 60_000)) % 1;
  return FASES.find((f) => posicao < f.ate) ?? FASES[FASES.length - 1];
}
