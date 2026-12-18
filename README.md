# Free AI Agent

A full-stack application that discovers, monitors, benchmarks, and compares free AI models across multiple providers. It also provides an AI chat interface that can use available models to answer user prompts.

## Features

### AI Providers
- Google Gemini
- Groq
- OpenRouter
- NVIDIA

### Model Discovery and Monitoring
- Automatically discovers available models from supported providers.
- Identifies free models.
- Checks model availability.
- Caches model information.
- Refreshes model data automatically every 30 minutes.
- Displays model statistics and provider information.

### AI Agent
- Sends prompts to available AI models.
- Supports multiple AI providers.
- Provides an interactive chat interface.
- Maintains conversation history in the frontend.

### Benchmark System
- Tests models across three categories:
  - Coding
  - Reasoning
  - General
- Calculates benchmark scores.
- Compares model performance.
- Tracks response times and test reliability.
- Stores benchmark results in PostgreSQL.
- Maintains benchmark history and performance trends.
- Runs scheduled benchmarks.

### Dashboard
- Overview of available free models.
- Model search and provider filtering.
- Latest benchmark status and results.
- Top-performing models by category.
- Benchmark history and performance trends.

## Technology Stack

| Component | Technologies |
|---|---|
| Frontend | React 19, Vite 8 |
| Routing | React Router |
| Backend | Node.js, Express 5 |
| Database | PostgreSQL |
| ORM | Prisma 6 |
| HTTP Client | Axios |
| Scheduling | node-cron |
| Security | Helmet, express-rate-limit |
| Testing | Node.js built-in test runner |
| Code Quality | ESLint |

## Project Structure

```text
free-ai-agent/
│
├── backend/
│   ├── prisma/
│   │   ├── migrations/
│   │   └── schema.prisma
│   │
│   ├── src/
│   │   ├── generated/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── ...
│   │   └── server.js
│   │
│   ├── .env.example
│   └── package.json
│
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   ├── pages/
│   │   ├── services/
│   │   ├── App.jsx
│   │   └── App.css
│   │
│   └── package.json
│
└── README.md
```

## Requirements

Before installing the project, make sure you have:

- Node.js
- Corepack
- PostgreSQL
- Git
- API keys for the providers you want to use

## Installation

### 1. Clone the repository

```bash
git clone https://github.com/SakerHashem/free-ai-agent.git
cd free-ai-agent
```

### 2. Install backend dependencies

```bash
cd backend
corepack npm install
```

### 3. Configure environment variables

Create a `.env` file inside the `backend` directory.

Use `.env.example` as a template:

```env
PORT=5000

DATABASE_URL="postgresql://USERNAME:PASSWORD@localhost:5432/free_ai_agent?schema=public"

GEMINI_API_KEY=
GROQ_API_KEY=
OPENROUTER_API_KEY=
NVIDIA_API_KEY=
TASK_REPORT_HMAC_SECRET=
PROJECT_MEMORY_ACCESS_TOKEN=
```

Replace the database credentials with your local PostgreSQL credentials.

Add the API keys for the providers you want to use.

Set `TASK_REPORT_HMAC_SECRET` to a cryptographically random value of at least 32 bytes. Set `PROJECT_MEMORY_ACCESS_TOKEN` to a separate cryptographically random value of at least 32 bytes before using project workspaces. Keep both values server-side and never commit or expose them. Keep it in the backend environment or deployment secret manager; never commit or expose it. Use the same stable value across backend instances: rotating it invalidates existing v2 reports. New v2 reports bind the task ID into the signed payload. Historical v1 reports and pre-binding v2 reports remain readable for compatibility but are marked unverified because they cannot be proven to belong to a specific task; retries regenerate them before finalizing. The backend refuses to generate or trust v2 research reports when this secret is missing or invalid.

**Important:** Never commit your `.env` file or expose your API keys publicly.

### 4. Create the PostgreSQL database

Create a PostgreSQL database named:

```text
free_ai_agent
```

Make sure the database connection string in `.env` matches your PostgreSQL configuration.

### 5. Generate Prisma Client and run migrations

From the `backend` directory:

```bash
corepack npm exec prisma -- generate
corepack npm exec prisma -- migrate deploy
```

These commands generate the Prisma Client and apply the existing database migrations.

For local development, use `migrate dev` when creating new schema migrations:

```bash
corepack npm exec prisma -- migrate dev
```

### 6. Start the backend

From the `backend` directory:

```bash
corepack npm run dev
```

The backend runs at:

```text
http://localhost:5000
```

### 7. Install frontend dependencies

Open another terminal:

```bash
cd frontend
corepack npm install
```

### 8. Start the frontend

```bash
corepack npm run dev
```

The frontend runs at:

```text
http://localhost:5173
```

## API Endpoints

The backend exposes the following main API endpoints:

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/models/stats` | Retrieve model statistics |
| GET | `/api/models/free` | Retrieve available free models |
| POST | `/api/models/refresh` | Refresh model information |
| POST | `/api/agent/ask` | Send a conversation to the AI Agent |
| GET | `/api/benchmarks/history` | Retrieve benchmark history |
| GET | `/api/benchmarks/trends` | Retrieve benchmark performance trends |
| POST | `/api/projects` | Create a project workspace (Bearer token required) |\n| GET | `/api/projects` | List project workspaces (Bearer token required) |\n| GET | `/api/projects/:id` | Retrieve project context and memories (Bearer token required) |\n| PATCH | `/api/projects/:id` | Update a project workspace (Bearer token required) |\n| DELETE | `/api/projects/:id` | Delete a project and its memories; linked tasks are detached (Bearer token required) |\n| POST | `/api/projects/:id/memories` | Add a typed project memory (Bearer token required) |\n| DELETE | `/api/projects/:id/memories/:memoryId` | Delete a project memory (Bearer token required) |\n| POST | `/api/tasks` | Create an AgentTask; project association requires the project token |
| POST | `/api/tasks/:id/plan` | Generate and persist a validated task plan |
| POST | `/api/tasks/:id/execute` | Execute a persisted plan through the safe tool allowlist |
| GET | `/api/tasks/:id` | Retrieve a task and its steps |
| PATCH | `/api/tasks/:id/cancel` | Cancel a task |

Project APIs require `Authorization: Bearer <PROJECT_MEMORY_ACCESS_TOKEN>`. Project-linked task listing, detail, planning, execution, retry, and mutation endpoints also require this token. If the server token is unset or shorter than 32 bytes, project APIs remain disabled. Saved memories are explicitly user-managed, bounded, and supplied to AI planning/analysis as untrusted reference data. The current PR adds the backend foundation; the project-management frontend is a subsequent phase.\n\nTask execution is manually triggered and runs steps sequentially. The allowlist contains read-only Tavily web search (`web_search`) and local text analysis (`analyze_text`); unsupported tools and unapproved steps are blocked. No background task worker is started by this endpoint.

Configure `TAVILY_API_KEY` in `backend/.env` (and in the deployed service environment) to enable `web_search`. Tavily currently offers a free Researcher plan with 1,000 API credits per month and no credit card requirement. If the key is missing, web search fails with a configuration error; the agent does not fall back to Wikipedia. Exhausting the free credits stops requests until the monthly reset unless an operator explicitly upgrades the Tavily account. Search results are read-only and include source URLs, domains, snippets, and publication dates when supplied by the provider.

All API endpoints use the backend base URL:

```text
http://localhost:5000/api
```

## Testing

### Backend tests

From the `backend` directory:

```bash
corepack npm test
```

### Frontend linting

From the `frontend` directory:

```bash
corepack npm run lint
```

### Frontend production build

```bash
corepack npm run build
```

### Preview production build

```bash
corepack npm run preview
```

## Automated Processes

The application includes scheduled background processes:

- Model discovery and refresh every 30 minutes.
- Scheduled benchmark execution.
- Benchmark results persisted in PostgreSQL.

## Persistent Task Worker

The standalone task worker remains available as a separate process: start it locally from `backend` with `npm run worker`; in development use `npm run dev:worker`. It polls PostgreSQL for queued tasks, plans them through the existing AI Task Planner, and executes approved plans through the existing safe tool allowlist.

The existing Express process can optionally host the same worker service. Set `ENABLE_EMBEDDED_WORKER=true` to enable it; the default is `false`, so local API startup does not start a task worker. The embedded worker starts only after the HTTP server is listening and shares the existing PostgreSQL connection and provider configuration. It has no separate planning, claim, lease, retry, or execution implementation. Multiple API instances continue to coordinate through the worker's atomic database claims.

Configure `TASK_WORKER_POLL_INTERVAL_MS`, `TASK_WORKER_CONCURRENCY`, `TASK_WORKER_LEASE_DURATION_MS`, `TASK_WORKER_SHUTDOWN_TIMEOUT_MS`, and `TASK_WORKER_RETRY_BACKOFF_BASE_MS` to tune polling, bounded concurrency, leases, shutdown grace, and retry delay. Defaults and bounds are documented in `backend/.env.example` and enforced by the worker.

Final task report generation uses `TASK_REPORT_MAX_OUTPUT_TOKENS` (default 4096, capped at 4096) to allow larger structured JSON responses. If a response is truncated or invalid, the report service makes exactly one repair request using the same persisted step evidence. Provider failures still follow the existing task retry policy.

For a single free Render Web Service, set `ENABLE_EMBEDDED_WORKER=true` in that service's environment and keep the existing `DATABASE_URL` and provider API-key variables configured there. Leave the flag unset or `false` locally. The repository has no Render Blueprint configuration. If you use a separate Render **Background Worker** instead, keep `ENABLE_EMBEDDED_WORKER=false` on the web service and set its start command to `npm run worker` with the same database and provider environment variables.

## Security

The backend includes:

- Helmet security headers.
- Rate limiting.
- CORS configuration.
- Request body size limits.
- Input validation.
- Environment-based API key configuration.

## Production Deployment

The application is currently configured for local development.

Before deploying to production, configure:

- Production PostgreSQL database.
- Production environment variables.
- Backend hosting and API URL.
- Frontend hosting and production API connection.
- Database migrations.
- HTTPS and production CORS settings.

Never expose provider API keys in frontend code.

## Project Goals

This project was built to explore and demonstrate:

- Full-stack application development.
- REST API design.
- Integration with multiple AI providers.
- AI model discovery and comparison.
- Automated benchmarking.
- PostgreSQL database design.
- Background scheduling.
- Backend security and testing.
- React dashboard development.

## Author

**Saker Hashem**

GitHub: [@SakerHashem](https://github.com/SakerHashem)
