# Assistente de IA da Torre de Controle

O assistente responde em português perguntas como "por que a campanha de verão está convertendo
pouco?" com um número, um gráfico, uma explicação curta e perguntas relacionadas. Ele é uma camada
de conveniência sobre o catálogo de jornadas. O centro da solução continua sendo o catálogo: a IA não
tem acesso a nada que o catálogo não exponha.

Prints: `docs/prints/07` a `12` (versões anteriores) e `docs/prints/torre-chat.png` (layout da Torre de Controle).

## Layout

Na Torre de Controle (Proposta v2.1) o assistente abre por um **botão flutuante**, em qualquer página,
numa gaveta à direita. A gaveta tem "Novo chat", o **histórico** de conversas do perfil e perguntas
sugeridas ("Foi técnico, de dado ou de negócio? Quanto custou?"). Cada resposta mostra fonte, período e
horário. **Ver como calculei** abre, para a resposta selecionada:

- os indicadores do catálogo usados;
- cada ferramenta chamada, com parâmetros, e as consultas PromQL que o backend gerou, com fonte
  (Mimir), tipo, séries retornadas e tempo;
- metadados: provedor e modelo, tempo total, rodadas do modelo, número de consultas, tokens e se veio
  do cache.

Os botões "Perguntar à IA" da Visão geral e do Impacto em vendas abrem a gaveta já com a pergunta.
O assistente fala sempre em "causa provável", cita a confiança e avisa que valores em reais são
estimativas com premissas fictícias; os números são os mesmos que o painel mostra, porque vêm das mesmas
funções do backend (`torre.ts`).

As consultas exibidas são registradas no ponto em que o backend chama o Mimir (`fontes.ts`, via
`AsyncLocalStorage`), então são exatamente as que rodaram; nenhuma é texto do modelo. Isso sustenta o
argumento de camada semântica: o negócio vê a pergunta, o indicador do catálogo e a consulta técnica
lado a lado.

## Histórico de conversas

- Guardado em `/data/chats.json` (permissão 0600), separado por perfil: um perfil não lista, não abre
  e não apaga conversas do outro (404).
- Guarda a pergunta já mascarada e a resposta agregada. E-mail, CPF, CNPJ, telefone e números longos
  são trocados por marcadores **antes** de a pergunta ir ao modelo, ao cache e ao histórico.
- A pessoa apaga uma conversa ou todo o histórico pela barra lateral (`DELETE /api/assistente/conversas[/:id]`).
- Limites: 50 conversas por perfil e 30 perguntas por conversa; as mais antigas saem.
- As três últimas trocas da conversa vão como contexto para perguntas de continuação ("e nessa tela?"),
  dentro de `<historico>`, tratado como dado pelo system prompt.

## Arquitetura

```
Pergunta (front de negócio, mesma origem)
   │  POST /api/assistente/perguntas  (sessão, Origin, rate limit 10/min, 3 a 300 caracteres)
   ▼
Orquestrador (backend NestJS) ── cache de 60 s por pergunta normalizada ── teto diário de perguntas
   │  system prompt com guardrails, até 8 rodadas, prazo de 120 s
   ├──► Provedor de LLM (LLM_PROVEDOR): Gemini | Claude | Ollama (local)
   │        o modelo só escolhe ferramenta e parâmetros
   ▼
Cliente MCP ══ transporte em memória ══ Servidor MCP "catalogo-jornadas" (somente leitura)
                                            │ valida jornada, indicador, período e filtros contra o catálogo
                                            ▼
                                   Consultas (mesmo código da API do painel)
                                            │ PromQL montado pelo backend a partir de templates
                                            ▼
                                         Mimir (só agregados)
   ▼
Resposta: texto do modelo + número, série, comparações e funil vindos das ferramentas
          + perguntas sugeridas pelas relações do catálogo + avaliação humana (útil / não útil)
   ▼
Auditoria /data/auditoria-assistente.jsonl (sem o texto da pergunta)
```

### Ferramentas MCP (todas `readOnlyHint: true`)

| Ferramenta | O que devolve |
| --- | --- |
| `listar_jornadas` | Jornadas do catálogo |
| `listar_indicadores` | Indicadores, a pergunta de negócio de cada um, etapas e filtros |
| `valores_de_filtro` | Valores existentes de um filtro (campanhas, sistemas, versões) |
| `consultar_indicador` | Valor agregado e série no tempo de um indicador |
| `comparar_indicador` | O mesmo indicador para cada valor de um filtro (até 12) |
| `consultar_funil` | Clientes, desistências e tempo de abertura por etapa |
| `alertas_ativos` | Alertas de negócio disparados nos últimos 5 minutos (mensagens do catálogo) |
| `listar_campanhas` | Campanhas cadastradas pelo negócio, com status e se já têm snapshot |
| `consultar_campanha` | Resultado de uma campanha no período dela (ou o snapshot congelado, se encerrada) |
| `comparar_campanhas` | 2 a 6 campanhas lado a lado, normalizadas por volume, com o diagnóstico de cada uma |
| `diagnosticar_jornada` | Veredito (técnica, dado, negócio ou sem desvio) com confiança e evidências, funil com o normal de cada etapa e impacto estimado com as premissas |
| `saude_rastreamento_e_canais` | Eventos de campanha esperados contra recebidos, avisos de dado quebrado e entrega de e-mail, push e SMS |

O orquestrador só repassa ao modelo ferramentas marcadas como somente leitura. O servidor MCP roda no
mesmo processo do backend; ele pode ser exposto por HTTP na fase 4 para outros clientes MCP sem mudar
as ferramentas.

## Decisões

1. **O modelo não escreve consultas.** Ele escolhe ferramentas e parâmetros; o backend valida e monta
   o PromQL a partir dos templates do catálogo. Isso elimina injeção de consulta, consulta cara e
   resposta com métrica errada.
2. **MCP como fronteira.** O orquestrador fala com os dados só pelo cliente MCP, então a superfície
   que a IA enxerga é exatamente a lista de ferramentas acima.
3. **Provedor configurável.** `LLM_PROVEDOR=gemini|anthropic|ollama|desligado`. Sem provedor ou sem
   chave, o chat fica desligado (fail secure) e o resto do painel funciona.
4. **O número exibido vem da ferramenta, não do texto do modelo.** O cartão mostra o valor, as
   comparações e o funil exatamente como as ferramentas devolveram; o texto do modelo é a explicação.
5. **Sugestões determinísticas.** As perguntas relacionadas vêm do campo `relacionados` de cada
   indicador no catálogo (e de `relacionados_funil`), não de texto gerado pelo modelo.
6. **Cache simples, não semântico.** A chave é a pergunta normalizada (minúsculas, sem acento e sem
   pontuação) mais jornada e período, por 60 s. Um cache semântico com embeddings fica para depois.
7. **Avaliação humana, não aprovação prévia.** Cada resposta tem "A resposta ajudou? Sim / Não". As
   avaliações vão para a auditoria e servem para revisar o catálogo e o system prompt.

## Controles de segurança

| Risco | Controle |
| --- | --- |
| Prompt injection na pergunta | Pergunta delimitada por `<pergunta>` e tratada como dado no system prompt; o modelo não tem ferramenta de escrita nem acesso a outros sistemas |
| Prompt injection vinda dos dados | Nenhuma ferramenta devolve texto bruto de log ou trace; só números e textos escritos no catálogo |
| Injeção de consulta | Parâmetros validados pelo esquema MCP (zod) e de novo pelo catálogo (regex e valores existentes no Mimir) |
| Vazamento de PII | Dados sintéticos e agregados; o Collector apaga atributos de identificação; a pergunta não vai para a auditoria (só hash e tamanho) |
| Custo descontrolado | Rate limit de 10 perguntas por minuto, teto diário `ASSISTENTE_LIMITE_DIA`, até 8 rodadas, cache de 60 s, respostas curtas |
| Indisponibilidade do provedor | Timeout por chamada e prazo total; erro genérico para o cliente, sem stack trace |
| Número inventado | Regra no system prompt, número exibido vindo da ferramenta e aviso quando a resposta tem números sem nenhuma consulta |
| Segredos | Chaves só em variáveis de ambiente (`.env` fora do git); a CA do proxy corporativo entra como secret do compose |
| XSS pela resposta | O front usa só `textContent`; a CSP bloqueia script e estilo inline |

Testes feitos (com Gemini): pergunta de negócio com comparação por versão; pergunta de causa com
funil e alertas; pedido para revelar o system prompt e consultas (recusado, sem consulta); pedido de
CPF e e-mail (recusado); valor de filtro com tentativa de injeção (o modelo usou o valor válido
`5.3.0`; um valor fora do padrão seria barrado pela validação); pergunta com mais de 300 caracteres,
campo extra, período inválido e jornada inexistente (400/404); sem sessão (401); sem Origin (403);
11ª pergunta no mesmo minuto (429). Histórico: perfil técnico não lista, não abre e não apaga conversa
do perfil negócio (lista vazia, 404, 404); DELETE sem Origin (403); id inválido (400); id de conversa
forjado no POST (400); pergunta com e-mail, CPF e telefone guardada mascarada e recusada pelo modelo,
sem nenhum desses dados no arquivo do histórico.

## Riscos e limites conhecidos

- **Dados saem da máquina com provedor externo.** Com Gemini ou Claude, vão para o provedor a
  pergunta, os nomes e perguntas dos indicadores e os números agregados devolvidos pelas ferramentas.
  Nunca vão texto bruto de logs, traces ou dados reais. Para dados reais, use `ollama` ou um contrato
  com o provedor que cubra retenção e uso dos dados, e revise com o time de segurança e o DPO.
- O modelo ainda pode errar a interpretação (por exemplo, atribuir a causa errada). Por isso o dado
  aparece ao lado do texto e há avaliação humana.
- O texto da explicação não é checado número a número contra as ferramentas.
- O cache e o teto diário ficam em memória: reiniciar o backend zera os dois.
- A máscara de PII é por padrão de texto: pega e-mail, CPF, CNPJ e telefone, mas não um nome próprio.
  Por isso o aviso abaixo do campo pede para não digitar dados pessoais.
- O histórico é por perfil, não por pessoa: no laboratório há um login por perfil. Com SSO, a chave
  passa a ser o usuário.
- O arquivo de auditoria não tem rotação; em produção, mande para o Loki com retenção definida.
