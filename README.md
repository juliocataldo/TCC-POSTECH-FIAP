# Observabilidade de negócio — laboratório (Tech Challenge)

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
         ┌───────────┴───────────┐
         ▼                       ▼
      Grafana              backend (NestJS) ◄── catalogo/jornadas.yaml
  (visão técnica)                │  só agregados
                                 ▼
                       front de negócio (http://localhost:8080)
```

- **Fase 1:** gerador sintético, LGTM e o painel Grafana com a prova retroativa.
- **Fase 2:** `catalogo/` (catálogo de jornadas em YAML), `backend/` (NestJS que traduz o
  catálogo em PromQL/TraceQL/LogQL e devolve só agregados) e o front de negócio, servido pelo
  próprio backend a partir de `backend/public/`.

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
4. Abra http://localhost:8080 para o painel de negócio e entre com o perfil e a chave do `.env`
   (`CHAVE_NEGOCIO` ou `CHAVE_TECNICO`). Use `localhost`, não `127.0.0.1`: o backend só aceita
   escrita vinda da origem configurada em `ORIGEM_PERMITIDA`.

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

Um ciclo de 40 minutos (`CICLO_MINUTOS`) comprime "um dia" de campanhas e se repete:

| Fase do ciclo | Parte do ciclo | O que acontece |
| --- | --- | --- |
| `antes` | 0% a 10% | Tráfego orgânico; Android 4.11/4.10 e iOS 7.3/7.2; jornada saudável; entrega de e-mail (inclusive boleto) em 81% |
| `campanha_verao` | 10% a 40% | Tráfego x3: 60% de `campanha_verao` e 12% de `campanha_reativacao_dezembro`. Sai a versão **Android 4.12**, e só nela a tela de simulação chama um endpoint lento (~30 s). O iOS segue normal. O login passa a ter 3% de erro |
| `correcao` | 40% a 50% | Hotfix Android 4.12.1; quem ainda está na 4.12 continua com a tela lenta |
| `campanha_dia_das_maes` | 50% a 65% | Tráfego x2: 45% de `campanha_dia_das_maes` e 20% de `campanha_indique_ganhe`; app normal |
| `campanha_black_friday` | 65% a 100% | Tráfego x3,5: 60% de `campanha_black_friday` e 15% de `campanha_indique_ganhe`; metade iOS; app normal |

Além da compra pela campanha, o gerador emite três jornadas curtas (login, cadastro de novo cliente e
pagamento), eventos de rastreamento de campanha e mensagens por canal. Duas campanhas têm um problema
que **não** é técnico, para a Torre separar as causas:

- **Reativação de dezembro** (e-mail): só ~55% dos eventos de desinstalação chegam à ferramenta de
  analytics. A campanha parece reter mais do que retém: é um problema de **dado**.
- **Indique e ganhe** (push): o app está normal, mas menos clientes seguem da oferta para a simulação.
  É um problema de **negócio** (oferta ou público).

Funil da compra: abertura do app → tela de oferta (tela 1) → tela de simulação (tela 2) → cadastro → compra.
Cada cliente tem uma "paciência" aleatória (média de 15 s); se a tela demora mais que isso,
ele desiste enquanto ela carrega. Os parâmetros ficam em `gerador-sintetico/src/cenario.js`.

## Dashboard técnico no Grafana

Prints de um ciclo completo em `docs/prints/` (`01-prova-retroativa.png` e `02-painel-completo.png`).

- **Resumo:** clientes que abriram o app, compras, conversão, clientes que desistiram esperando a tela 2, sessões sem crash.
- **Prova retroativa:** % que segue da tela 1 para a tela 2 lado a lado com o tempo de abertura da tela 2; funil por tela com tempo p95; tempo por versão do app; clientes perdidos por origem.
- **Diagnóstico técnico:** traces das chamadas lentas (até a consulta ao banco), logs de crash e de consulta lenta, crashes por versão.
- **Custo da telemetria (secundário):** volume por tipo de sinal que entra no Collector e séries ativas da jornada.

Filtros: origem (campanha ou orgânico), sistema (Android/iOS) e versão do app.
O dashboard é gerado por `grafana/gerar-dashboard.mjs`; edite o script e rode
`node grafana/gerar-dashboard.mjs grafana/dashboards/jornada-campanha.json`.

## Torre de Controle de Marketing (Proposta v2.1)

O site segue o protótipo da Proposta v2.1: menu lateral escuro, uma pergunta por tela e status sempre
escrito por extenso (Crítico, Atenção, Normal). Tudo é calculado no servidor (`backend/src/torre.ts`),
a partir de métricas agregadas; nenhuma tela mostra cliente individual.

| Página | O que responde |
| --- | --- |
| **Visão geral** | "Tem algo custando vendas agora?" Veredito da jornada da campanha (causa provável técnica, de dado ou de negócio, com confiança), aviso de dado quebrado, conversão contra o normal, receita em risco por hora, alertas abertos, as quatro jornadas (compra, login, cadastro, pagamento), últimos alertas, próximo passo sugerido e os indicadores que a pessoa escolheu |
| **Saúde do app** | Tempo para a tela abrir ao longo do período com a faixa normal e marcas de campanha no ar e versão nova; conversão por sistema e versão; telas das jornadas; saúde do rastreamento (eventos esperados contra recebidos) e dos canais (e-mail, push, SMS). No perfil técnico, também o diagnóstico (Tempo e Loki) e o cadastro de indicadores |
| **Impacto em vendas** | Desistências a mais, compras e receita perdidas, mídia paga sem retorno; funil com o normal de cada etapa; diagnóstico com evidências e premissas; ranking das campanhas com falha |
| **Histórico de campanhas** | Conversão, meta, problema detectado e tipo de causa de cada campanha (encerradas vêm do snapshot), mais o cadastro, o encerramento e a comparação de campanhas |
| **Central de alertas** | Alertas de app, campanha, dados e canais, com impacto, "Assumir" e "Acionar time"; regras ativas |
| **Custos** (futuro) | A estimativa de custo da telemetria da jornada; o custo por jornada é da próxima onda |

**Como o veredito é calculado.** O "normal" de cada etapa vem dos segmentos (sistema + versão) que abrem
a tela no tempo, nas últimas 6 horas. A causa é **técnica** quando algum segmento abre a etapa acima de
2x o limite e a desistência nela passa do normal; a confiança é **alta** quando a desistência mais que
dobra e há outro sistema ou versão abrindo a mesma tela no tempo. É de **dado** quando a campanha
filtrada tem evento de rastreamento abaixo de 80% do esperado, e de **negócio** quando o app está normal
e a conversão fica abaixo de 85% do normal (ou da meta cadastrada). O impacto converte as desistências
a mais em compras (pela conversão normal depois da etapa) e em receita pelas premissas do catálogo
(`torre.premissas`): ticket médio de R$ 80 e custo de mídia de R$ 0,90 por sessão, **ambos fictícios**.

**Acionar time técnico** abre um chamado pré-preenchido (jornada, campanha, etapa, sistema e versão,
veredito, impacto e evidências) para a pessoa copiar. Nada é enviado para fora. **Assumir** um alerta
guarda só o perfil e o horário, em memória.

Termos-chave (conversão, desistência, tempo para abrir, rastreamento, confiança, normal) têm explicação
ao passar o mouse, tirada do glossário do catálogo. O assistente fica num botão flutuante; cada
resposta mostra fonte, período e horário, e "Ver como calculei" abre as consultas por trás dela.

Prints em `docs/prints/torre-*.png`. Os prints `01` a `17` são das fases anteriores (Grafana, painel
de negócio, primeiro chat e campanhas) e ficam como histórico da evolução.

Endpoints (todos sob `/api`, sessão em cookie httpOnly):

| Método e rota | Perfil |
| --- | --- |
| `POST/DELETE/GET /sessao` | público (login com limite de 5/min) |
| `GET /torre/config`, `/torre/visao-geral`, `/torre/saude`, `/torre/impacto`, `/torre/historico`, `/torre/alertas`, `/torre/chamado` | negócio e técnico |
| `POST /torre/alertas/:id/assumir` | negócio e técnico |
| `GET /jornadas`, `/jornadas/:id`, `/:id/funil`, `/:id/indicadores/:ind`, `/:id/alertas`, `/:id/custo` | negócio e técnico |
| `GET/PUT /preferencias/:jornada` | negócio e técnico |
| `GET /jornadas/:id/diagnostico` | técnico |
| `GET /catalogo/metricas`, `POST /catalogo/jornadas/:id/indicadores[/teste]`, `DELETE .../:ind` | técnico |
| `GET /assistente`, `POST /assistente/perguntas` (10/min), `POST /assistente/respostas/:id/avaliacao` | negócio e técnico |
| `GET /assistente/conversas[/:id]`, `DELETE /assistente/conversas[/:id]` (só as do próprio perfil) | negócio e técnico |
| `GET /campanhas`, `GET /campanhas/:id`, `POST /campanhas/comparacao` | negócio e técnico |
| `POST /campanhas`, `PUT /campanhas/:id`, `POST /campanhas/:id/encerramento`, `DELETE /campanhas/:id` | negócio |

Fluxo de cadastro de indicador (perfil técnico, em Saúde do app): o técnico escreve uma consulta PromQL
sobre métricas `app_*` usando os marcadores `{{filtros}}` e `{{periodo}}`, clica em **Testar** e depois
em **Cadastrar**. O indicador aparece para o negócio em "Escolher indicadores", marcado como *novo*.
Indicadores cadastrados ficam no volume `backend-data`, não no YAML. Os preços do cartão de custo são
**hipotéticos** (`catalogo/jornadas.yaml`, bloco `custo`).

## Campanhas

A aplicação está sempre instrumentada; a campanha não se "cria" no app. O que o negócio cadastra em
**Histórico de campanhas** é o contexto: nome, a etiqueta de origem que o app já envia (label `campanha`,
vinda da UTM), canal, período, objetivo, jornada e, opcionalmente, a **meta de conversão**. Com isso o backend monta a visão da campanha filtrando os
sinais pela etiqueta e pelo período:

- sessões, clientes, compras, conversão e crashes por mil sessões;
- funil com desistência por 100 clientes e tempo de abertura (95%) de cada tela;
- mix de versão do app, sistema e dia da semana, para a comparação ser justa;
- causa técnica provável: a tela mais acima do limite de abertura e a versão em que ela é mais lenta;
- veredito da Torre (técnica, dado, negócio ou sem desvio) e impacto estimado, guardados no snapshot.

**Encerrar** congela a visão num snapshot (`/data/campanhas.json`, permissão 0600) que não muda mais,
mesmo quando os dados brutos expiram no Mimir (72 h no laboratório). Campanha encerrada não pode ser
editada nem apagada. **Comparar** põe 2 a 6 campanhas da mesma jornada lado a lado, com taxas
normalizadas por volume e o diagnóstico de cada uma. Só o perfil de negócio cadastra, edita, encerra e
apaga (RBAC no servidor); o técnico consulta e compara. O assistente do chat lê campanhas e snapshots
pelas ferramentas MCP `listar_campanhas`, `consultar_campanha` e `comparar_campanhas`. Abaixo da meta
com o app normal, a Central de alertas aponta causa provável de negócio.

**Decisão de cardinalidade.** Cada valor de `campanha` é uma série nova no Mimir, multiplicada por
etapa, sistema e versão. Por isso:

1. A campanha **não** vira um label novo por cadastro: o backend só filtra pelo label que já existe.
2. O Collector (`transform/limitar_campanha`) aceita só `organico` ou `campanha_<nome>` (até 40
   caracteres); qualquer outro valor (UTM livre, ID de clique) vira `outra`. Um app mal configurado não
   explode o número de séries.
3. No app real, só campanhas ativas devem sair com etiqueta própria (o resto como `organico`). O
   histórico de campanhas encerradas fica no snapshot, não em séries antigas no Mimir.
4. Cadastro limitado a 200 campanhas, 90 dias cada.

Testes feitos: técnico tentando cadastrar (403); etiqueta com tentativa de injeção de PromQL, fim antes do
início, canal inválido, campo extra e nome longo (400); sem Origin (403); sem sessão (401); etiqueta
repetida em período sobreposto (409). Depois de encerrar: técnico encerrando (403); encerrar de novo, editar e apagar a
encerrada (409); o snapshot lido duas vezes, com 15 s de intervalo, é idêntico; comparar só uma campanha (400).

Prints: `docs/prints/torre-historico.png` (e, da fase anterior, `14` a `17`).

## Assistente de IA (opcional)

O assistente abre pelo botão flutuante, em qualquer página; a pessoa pergunta em português ("qual versão do app deixa a
simulação mais lenta?") e recebe o número, o gráfico ou a comparação de onde ele saiu, uma explicação
curta e perguntas relacionadas tiradas do catálogo. Ele também responde sobre campanhas cadastradas e
as compara, e responde "foi técnico, de dado ou de negócio, e quanto custou?" (ferramenta
`diagnosticar_jornada`) e "os eventos das campanhas estão chegando?" (`saude_rastreamento_e_canais`).
A gaveta tem histórico de conversas (por perfil, sem dados pessoais, com opção de apagar). "Ver como
calculei" mostra os indicadores usados, as consultas PromQL que o backend gerou, a fonte,
o tempo e as séries de cada resposta. Tema claro e escuro. Prints em `docs/prints/07` a `12`. Arquitetura,
decisões e riscos em [`docs/assistente-ia.md`](docs/assistente-ia.md).

O modelo não escreve consultas: ele usa ferramentas de um servidor MCP somente leitura sobre o
catálogo, e o backend valida os parâmetros e monta a consulta.

Para ligar, escolha o provedor no `.env`:

| Provedor | Variáveis |
| --- | --- |
| Gemini | `LLM_PROVEDOR=gemini` e `GEMINI_API_KEY` (modelo padrão `gemini-3.8-flash`) |
| Claude | `LLM_PROVEDOR=anthropic` e `ANTHROPIC_API_KEY` (modelo padrão `claude-opus-5-5`) |
| Local | `LLM_PROVEDOR=ollama` e `docker compose --profile ia-local up -d`, depois `docker compose exec ollama ollama pull qwen2.5:3b` |

`LLM_MODELO` troca o modelo e `ASSISTENTE_LIMITE_DIA` limita as perguntas por dia. Depois de mudar o
`.env`, rode `docker compose up -d backend`.

> **Atenção com provedor externo (Gemini ou Claude):** saem da máquina só a pergunta, os nomes dos
> indicadores do catálogo e números agregados. Nunca texto bruto de logs ou traces, nem dados reais.
> Este laboratório usa somente dados sintéticos. Para dados reais, use o modelo local ou um contrato
> com o provedor aprovado pela segurança da informação.

## Métricas emitidas

| Métrica (no Mimir) | Tipo | Labels |
| --- | --- | --- |
| `app_sessao_inicio_total` | contador | campanha, os, versao_app |
| `app_jornada_etapa_total` | contador | etapa, campanha, os, versao_app |
| `app_tela_abandono_total` | contador | etapa, campanha, os, versao_app |
| `app_tela_ttfd_seconds` | histograma | etapa, campanha, os, versao_app |
| `app_crash_total` | contador | etapa, campanha, os, versao_app |
| `app_requisicao_erro_total` | contador | jornada, etapa, campanha, os, versao_app |
| `app_rastreamento_esperado_total`, `app_rastreamento_recebido_total` | contador | campanha, evento |
| `app_canal_enviado_total`, `app_canal_entregue_total` | contador | canal, campanha |

Cardinalidade baixa de propósito: 11 etapas (5 da compra e 6 das jornadas curtas) x 6 origens x
2 sistemas x até 6 versões no pior caso; rastreamento e canais não levam sistema nem versão
(4 eventos ou 3 canais x 6 origens).

## Escolhas de segurança

- Portas publicadas só em `127.0.0.1` (Grafana 3000, OTLP 4317/4318). Mimir, Loki e Tempo não ficam expostos.
- Imagens com versão fixada; o gerador roda sem root, com filesystem somente leitura e sem capabilities.
- Senha do Grafana só no `.env` (fora do git); sem login anônimo, sem cadastro aberto, sem telemetria do Grafana.
- O Collector apaga atributos de identificação pessoal (`enduser.id`, `user.email`, `client.address` etc.) antes de qualquer backend: defesa em profundidade para LGPD.
- Dependências do gerador com versão exata e `npm audit` sem vulnerabilidades na data da criação.
- Backend: JWT HS256 com algoritmo fixado, `iss`, `aud` e expiração de 8 h, em cookie httpOnly e
  SameSite=Strict; chaves comparadas em tempo constante; papéis checados no servidor; rate limit
  global e mais apertado no login; escrita só da origem permitida; CORS restrito; helmet com CSP
  sem inline; erros sem stack trace; `npm audit` sem vulnerabilidades.
- O cliente nunca manda texto de consulta: escolhe indicador, período (lista fechada) e filtros,
  que são validados por regex e contra os valores que existem no Mimir. Consultas cadastradas pelo
  técnico passam por lista de funções permitidas, só métricas `app_*`, sem `__name__`, e precisam
  devolver uma única série (só agregados).
- O backend também roda sem root, com filesystem somente leitura, sem capabilities e com porta só
  em `127.0.0.1:8080`. Em produção, sirva atrás de TLS e ligue `COOKIE_SEGURO=true` (HSTS e cookie Secure).

## Versões

| Componente | Imagem |
| --- | --- |
| Grafana | `grafana/grafana:12.4.17` |
| Mimir | `grafana/mimir:2.17.12` |
| Loki | `grafana/loki:3.7.11` |
| Tempo | `grafana/tempo:2.10.11` |
| OTel Collector | `otel/opentelemetry-collector-contrib:0.166.0` |
| Gerador | `node:24.24.0-alpine3.24` + OpenTelemetry JS 3.x |
| Backend | `node:24.24.0-alpine3.24` + NestJS 11, MCP SDK 1.32, SDKs `@google/genai` e `@anthropic-ai/sdk` |
| Modelo local (opcional) | `ollama/ollama:0.40.21` |

Mimir 3.x e Tempo 3.x mudaram de arquitetura; ficamos nas linhas 2.x, que seguem recebendo
correções, para manter o laboratório simples.
