# Backend (Fase 3, ainda não implementado)

Serviço fino em Node.js/NestJS que:

- lê o catálogo de jornadas (`../catalogo/jornadas.yaml`);
- traduz cada indicador em PromQL, TraceQL ou LogQL;
- consulta Mimir, Tempo e Loki e devolve **apenas agregados** (nunca eventos individuais);
- expõe o cartão de custo por jornada.

Requisitos de segurança já combinados: AuthN/AuthZ em todas as rotas, validação de input
(nenhuma consulta montada por concatenação de texto vindo do cliente: o cliente escolhe
indicadores e filtros de uma lista fechada), rate limiting, CORS restrito, helmet, logs sem PII.
