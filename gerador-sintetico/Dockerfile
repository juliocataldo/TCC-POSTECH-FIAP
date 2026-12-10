# syntax=docker/dockerfile:1
FROM node:24.24.0-alpine3.24

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./

# Redes com inspeção TLS (proxy corporativo): passe a CA raiz como build secret,
# sem desligar a verificação TLS e sem gravar a CA na imagem. Veja o README.
#   CORP_CA_FILE=/caminho/ca.pem docker compose build
RUN --mount=type=secret,id=corp_ca,required=false \
    if [ -s /run/secrets/corp_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/corp_ca; fi; \
    npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY src ./src

# Roda sem root.
USER node
CMD ["node", "src/index.js"]
