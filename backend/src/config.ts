// Configuração só por variáveis de ambiente. Fail secure: sem segredo válido, não sobe.

function obrigatoria(nome: string, minimo = 1): string {
  const v = process.env[nome];
  if (!v || v.length < minimo) {
    throw new Error(`Variável ${nome} ausente ou curta demais (mínimo ${minimo} caracteres).`);
  }
  return v;
}

export const config = {
  porta: Number(process.env.PORTA ?? 8080),
  jwtSegredo: new TextEncoder().encode(obrigatoria('JWT_SEGREDO', 32)),
  jwtEmissor: 'obs-negocio-backend',
  jwtAudiencia: 'obs-negocio-web',
  jwtValidadeSegundos: 8 * 60 * 60,
  chaves: {
    negocio: obrigatoria('CHAVE_NEGOCIO', 16),
    tecnico: obrigatoria('CHAVE_TECNICO', 16),
  },
  cookieSeguro: process.env.COOKIE_SEGURO === 'true',
  origemPermitida: process.env.ORIGEM_PERMITIDA ?? 'http://localhost:8080',
  mimirUrl: process.env.MIMIR_URL ?? 'http://mimir:9009/prometheus',
  lokiUrl: process.env.LOKI_URL ?? 'http://loki:3100',
  tempoUrl: process.env.TEMPO_URL ?? 'http://tempo:3200',
  catalogoArquivo: process.env.CATALOGO_ARQUIVO ?? '/app/catalogo/jornadas.yaml',
  dadosDir: process.env.DADOS_DIR ?? '/data',
  timeoutConsultaMs: 10_000,
};

export type Perfil = 'negocio' | 'tecnico';
