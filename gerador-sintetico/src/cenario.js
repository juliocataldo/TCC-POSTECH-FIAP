// Cenário da prova retroativa. Todos os números são SINTÉTICOS e ajustáveis.
// Eles reproduzem o formato do caso real (tela 2 com ~40 s), não os valores reais.

export const CENARIO = {
  jornada: 'campanha-app-varejo',
  nomeCampanha: 'campanha_verao',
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

// Um ciclo se repete a cada CICLO_MINUTOS:
//  0%-20%  antes      : tráfego orgânico, versão 5.2.0, tudo normal
//  20%-70% campanha   : tráfego x3, release 5.3.0 junto da campanha, tela 2 lenta
//  70%-100% correcao  : hotfix 5.3.1 (endpoint com cache), campanha segue
const FASES = [
  {
    id: 'antes',
    ate: 0.2,
    descricao: 'tráfego orgânico, app 5.2.0, jornada saudável',
    multiplicadorTrafego: 1,
    fracaoCampanha: 0,
    versoes: ['5.2.0', '5.2.0', '5.2.0', '5.1.4'],
    versoesLentas: [],
  },
  {
    id: 'campanha',
    ate: 0.7,
    descricao: 'campanha no ar e release 5.3.0; tela de simulação passa a chamar endpoint novo sem índice',
    multiplicadorTrafego: 3,
    fracaoCampanha: 0.7,
    versoes: ['5.3.0', '5.3.0', '5.3.0', '5.3.0', '5.2.0', '5.1.4'],
    versoesLentas: ['5.3.0'],
  },
  {
    id: 'correcao',
    ate: 1,
    descricao: 'hotfix 5.3.1 publicado; tela de simulação volta ao normal',
    multiplicadorTrafego: 3,
    fracaoCampanha: 0.7,
    versoes: ['5.3.1', '5.3.1', '5.3.1', '5.3.0', '5.2.0'],
    versoesLentas: ['5.3.0'],
  },
];

export function fasePara(decorridoMs, cicloMinutos) {
  const posicao = (decorridoMs / (cicloMinutos * 60_000)) % 1;
  return FASES.find((f) => posicao < f.ate) ?? FASES[FASES.length - 1];
}
