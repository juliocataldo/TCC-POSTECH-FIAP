// Cenário da prova retroativa. Todos os números são SINTÉTICOS e ajustáveis.
// Eles reproduzem o formato do caso real (tela 2 com ~40 s), não os valores reais.

export const CENARIO = {
  jornada: 'campanha-app-varejo',
  fracaoAndroid: 0.62,
  etapaProblema: '3_tela_simulacao',
  ttfdLentoMediana: 38, // segundos: a "tela de 40 s"
  pacienciaMediaSegundos: 15, // quanto, em média, o cliente espera uma tela carregar
  etapas: [
    { id: '1_abertura_app', intencao: 1, ttfdMediana: 1.8, tempoNaTela: 4, crash: 0.002 },
    { id: '2_tela_oferta', intencao: 0.9, ttfdMediana: 1.2, tempoNaTela: 8, crash: 0.002, rota: { normal: '/v1/ofertas', lenta: '/v1/ofertas' } },
    {
      id: '3_tela_simulacao',
      intencao: 0.72,
      ttfdMediana: 1.6,
      tempoNaTela: 25,
      crash: 0.003,
      rota: { normal: '/v1/ofertas/{id}/simulacao', lenta: '/v2/ofertas/{id}/simulacao' },
    },
    { id: '4_cadastro', intencao: 0.55, ttfdMediana: 1.3, tempoNaTela: 40, crash: 0.002, rota: { normal: '/v1/cadastro', lenta: '/v1/cadastro' } },
    { id: '5_compra', intencao: 0.6, ttfdMediana: 1.1, tempoNaTela: 5, crash: 0.001, rota: { normal: '/v1/pedidos', lenta: '/v1/pedidos' } },
  ],
};

// Um ciclo se repete a cada CICLO_MINUTOS, com três campanhas em sequência:
//  0%-15%   antes        : tráfego orgânico, versão 5.2.0, tudo normal
//  15%-45%  verão        : campanha_verao, tráfego x3, release 5.3.0 junto: tela de simulação lenta
//  45%-55%  correção     : hotfix 5.3.1 (endpoint com cache), campanha_verao segue
//  55%-75%  dia das mães : campanha_dia_das_maes, tráfego x2, versões 5.3.1 e 5.2.0, jornada saudável
//  75%-100% black friday : campanha_black_friday, tráfego x3,5, mais iOS, versão 5.3.1, jornada saudável
// Assim a comparação entre campanhas mostra a prova retroativa: o verão converteu menos por causa técnica.
const FASES = [
  {
    id: 'antes',
    ate: 0.15,
    descricao: 'tráfego orgânico, app 5.2.0, jornada saudável',
    campanha: null,
    multiplicadorTrafego: 1,
    fracaoCampanha: 0,
    versoes: ['5.2.0', '5.2.0', '5.2.0', '5.1.4'],
    versoesLentas: [],
  },
  {
    id: 'campanha_verao',
    ate: 0.45,
    descricao: 'campanha de verão no ar e release 5.3.0; tela de simulação passa a chamar endpoint novo sem índice',
    campanha: 'campanha_verao',
    multiplicadorTrafego: 3,
    fracaoCampanha: 0.7,
    versoes: ['5.3.0', '5.3.0', '5.3.0', '5.3.0', '5.2.0', '5.1.4'],
    versoesLentas: ['5.3.0'],
  },
  {
    id: 'correcao',
    ate: 0.55,
    descricao: 'hotfix 5.3.1 publicado; tela de simulação volta ao normal',
    campanha: 'campanha_verao',
    multiplicadorTrafego: 3,
    fracaoCampanha: 0.7,
    versoes: ['5.3.1', '5.3.1', '5.3.1', '5.3.0', '5.2.0'],
    versoesLentas: ['5.3.0'],
  },
  {
    id: 'campanha_dia_das_maes',
    ate: 0.75,
    descricao: 'campanha de Dia das Mães; versões 5.3.1 e 5.2.0, jornada saudável',
    campanha: 'campanha_dia_das_maes',
    multiplicadorTrafego: 2,
    fracaoCampanha: 0.6,
    versoes: ['5.3.1', '5.3.1', '5.3.1', '5.2.0'],
    versoesLentas: [],
  },
  {
    id: 'campanha_black_friday',
    ate: 1,
    descricao: 'campanha de Black Friday; mais clientes iOS, versão 5.3.1, jornada saudável',
    campanha: 'campanha_black_friday',
    multiplicadorTrafego: 3.5,
    fracaoCampanha: 0.75,
    fracaoAndroid: 0.5,
    versoes: ['5.3.1', '5.3.1', '5.3.1', '5.3.1', '5.2.0'],
    versoesLentas: [],
  },
];

export function fasePara(decorridoMs, cicloMinutos) {
  const posicao = (decorridoMs / (cicloMinutos * 60_000)) % 1;
  return FASES.find((f) => posicao < f.ate) ?? FASES[FASES.length - 1];
}
