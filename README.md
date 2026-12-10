# Observabilidade de negócio — laboratório (Tech Challenge, Fase 1)

Protótipo local que transforma telemetria técnica de um app mobile em respostas de negócio.
A primeira entrega é a **prova retroativa** do caso que motivou o trabalho: uma campanha que
"não converteu" porque a tela 2 levava cerca de 40 s para abrir.

> **Somente dados sintéticos.** Nada aqui vem de produção, e nenhum dado pessoal é gerado
> (sem ID de usuário, e-mail, IP ou device ID). A organização estudada aparece como **XPTO**,
> nome anonimizado de uma organização real. Não aponte este ambiente para dados reais.

## Arquitetura

```
gerador-sintetico (Node.js + OpenTelemetry SDK)
        │  OTLP/HTTP
        ▼
OpenTelemetry Collector ── remove atributos de PII, limita memória, faz batch
        │            │            │
     métricas       logs        traces
        ▼            ▼            ▼
      Mimir         Loki        Tempo
        └────────────┼────────────┘
                     ▼
                  Grafana  ──►  painel "Jornada da campanha" (linguagem de negócio)
```

Fases seguintes (pastas já criadas): `catalogo/` (rascunho do catálogo de jornadas),
`backend/` (NestJS que traduz o catálogo em PromQL/TraceQL/LogQL e devolve só agregados) e
`frontend/` (interface de negócio que consome só o backend).

## Como subir

Pré-requisitos: Docker com Compose v2 (Docker Desktop ou Rancher Desktop) e ~3 GB de RAM livres.

1. Crie o `.env` a partir do exemplo e troque a senha do Grafana:

```powershell
Copy-Item .env.example .env
```

2. Suba tudo:

```powershell
docker compose up -d --build
```

3. Abra http://localhost:3000, entre com o usuário e a senha do `.env`. O painel
   **Jornada da campanha** abre como página inicial.

Para ver um ciclo completo mais rápido (antes, campanha e correção em 12 minutos):

```powershell
$env:CICLO_MINUTOS=12; docker compose up -d gerador
```

Para desligar e apagar os dados:

```powershell
docker compose down -v
```

### Rede corporativa com inspeção TLS

Se o build do gerador falhar com `SELF_SIGNED_CERT_IN_CHAIN`, exporte a CA raiz do proxy
corporativo em PEM e passe o caminho em `CORP_CA_FILE`. A CA entra só como *build secret*:
não fica na imagem nem no repositório, e a verificação TLS continua ligada.

```powershell
$env:CORP_CA_FILE="C:\caminho\para\ca-corporativa.pem"; docker compose build gerador
```

## O cenário simulado

| Fase do ciclo | Parte do ciclo | O que acontece |
| --- | --- | --- |
| `antes` | 0% a 20% | Tráfego orgânico, app 5.2.0, jornada saudável |
| `campanha` | 20% a 70% | Tráfego x3, 70% vindo da campanha; release 5.3.0 sai junto e a tela de simulação passa a chamar um endpoint novo com consulta sem índice (TTFD ~38 s) |
| `correcao` | 70% a 100% | Hotfix 5.3.1; quem ainda está na 5.3.0 continua com a tela lenta |

Funil: abertura do app → tela de oferta (tela 1) → tela de simulação (tela 2) → cadastro → compra.
Cada cliente tem uma "paciência" aleatória (média de 15 s); se a tela demora mais que isso,
ele desiste enquanto ela carrega. Os parâmetros ficam em `gerador-sintetico/src/cenario.js`.

## O que o painel mostra

Prints de um ciclo completo em `docs/prints/` (`01-prova-retroativa.png` e `02-painel-completo.png`).

- **Resumo:** clientes que abriram o app, compras, conversão, clientes que desistiram esperando a tela 2, sessões sem crash.
- **Prova retroativa:** % que segue da tela 1 para a tela 2 lado a lado com o tempo de abertura da tela 2; funil por tela com tempo p95; tempo por versão do app; clientes perdidos por origem.
- **Diagnóstico técnico:** traces das chamadas lentas (até a consulta ao banco), logs de crash e de consulta lenta, crashes por versão.
- **Custo da telemetria (secundário):** volume por tipo de sinal que entra no Collector e séries ativas da jornada.

Filtros: origem (campanha ou orgânico), sistema (Android/iOS) e versão do app.
O dashboard é gerado por `grafana/gerar-dashboard.mjs`; edite o script e rode
`node grafana/gerar-dashboard.mjs grafana/dashboards/jornada-campanha.json`.

## Métricas emitidas

| Métrica (no Mimir) | Tipo | Labels |
| --- | --- | --- |
| `app_sessao_inicio_total` | contador | campanha, os, versao_app |
| `app_jornada_etapa_total` | contador | etapa, campanha, os, versao_app |
| `app_tela_abandono_total` | contador | etapa, campanha, os, versao_app |
| `app_tela_ttfd_seconds` | histograma | etapa, campanha, os, versao_app |
| `app_crash_total` | contador | etapa, campanha, os, versao_app |

Cardinalidade baixa de propósito: 5 etapas x 2 origens x 2 sistemas x 4 versões.

## Escolhas de segurança

- Portas publicadas só em `127.0.0.1` (Grafana 3000, OTLP 4317/4318). Mimir, Loki e Tempo não ficam expostos.
- Imagens com versão fixada; o gerador roda sem root, com filesystem somente leitura e sem capabilities.
- Senha do Grafana só no `.env` (fora do git); sem login anônimo, sem cadastro aberto, sem telemetria do Grafana.
- O Collector apaga atributos de identificação pessoal (`enduser.id`, `user.email`, `client.address` etc.) antes de qualquer backend: defesa em profundidade para LGPD.
- Dependências do gerador com versão exata e `npm audit` sem vulnerabilidades na data da criação.

## Versões

| Componente | Imagem |
| --- | --- |
| Grafana | `grafana/grafana:12.4.17` |
| Mimir | `grafana/mimir:2.17.12` |
| Loki | `grafana/loki:3.7.11` |
| Tempo | `grafana/tempo:2.10.11` |
| OTel Collector | `otel/opentelemetry-collector-contrib:0.166.0` |
| Gerador | `node:24.24.0-alpine3.24` + OpenTelemetry JS 3.x |

Mimir 3.x e Tempo 3.x mudaram de arquitetura; ficamos nas linhas 2.x, que seguem recebendo
correções, para manter o laboratório simples.
