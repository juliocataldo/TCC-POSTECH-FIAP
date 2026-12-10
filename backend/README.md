# Backend e front de negócio (Fase 2)

Serviço NestJS que lê o catálogo de jornadas (`../catalogo/jornadas.yaml`), consulta Mimir,
Tempo e Loki e devolve **apenas agregados**. O front de negócio é estático e fica em `public/`,
servido pelo próprio backend (mesma origem, sem CORS aberto).

- `src/config.ts`: variáveis de ambiente validadas na subida (falha fechada se faltar segredo).
- `src/auth.ts`: login por perfil, JWT em cookie httpOnly, guards de origem, papel e sessão.
- `src/fontes.ts`: clientes de Mimir, Loki e Tempo com timeout e erro genérico.
- `src/catalogo.ts`: catálogo, períodos, filtros, validação e cadastro de indicadores.
- `src/*.controller.ts`: rotas `/api` (veja a tabela no README da raiz).

Rodar: `docker compose up -d --build backend` na raiz e abrir http://localhost:8080.
