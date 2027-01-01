# Shortly

A URL shortener built to learn backend engineering: data modelling, caching, background work, security and honest measurement.

- Short links with custom endings, expiry dates, pausing and editing
- Fast redirects through a Redis cache that falls back to PostgreSQL
- Click analytics processed by a background worker
- Accounts with rotating refresh tokens, rate limits and idempotent creation
- **Scale Lab**, a simulator for sharding, hot links and failing servers

```mermaid
flowchart LR
  B[Browser] --> W[Next.js on Vercel]
  W -- "/api" --> A[Express API]
  V[Visitor] -- "/abc" --> A
  A --> R[(Redis)]
  A --> P[(PostgreSQL on Neon)]
  R -- "click stream" --> K[Worker]
  K --> P
```

## Run it

You need Node.js 22.12 or newer. You do **not** need Docker, PostgreSQL or Redis.

```bash
npm install
npm run demo
```

Open http://localhost:3001 and create an account. The demo uses temporary databases, so all data is gone when you stop it with Ctrl+C.

### With your own databases

```bash
cp .env.example .env.local   # fill in DATABASE_URL, DATABASE_URL_UNPOOLED, JWT_SECRET, REDIS_URL
npm run db:generate
npm run db:migrate
npm run dev                  # API on port 3000
npm run dev:worker           # click analytics; needs REDIS_URL
npm run dev:client           # website on port 3001
```

## Test it

| Command | What it does |
|---|---|
| `npm test` | Unit and integration tests on temporary PostgreSQL and Redis servers |
| `npm run typecheck` | TypeScript checks for all packages |
| `npm run test:e2e` | Browser tests. Needs Chrome and a running `npm run demo` |
| `npm run bench -- <path to k6>` | Load tests with and without the cache. Run `npm run build:server` first |

## Structure

```text
server              Express API, worker, all business logic
client              Next.js website; talks only to the API
packages/database   Prisma schema, migrations, repositories
packages/scale-lab  Simulator; not used by the server
load-tests          k6 scripts
docs                Design, decisions and results
```

## Documentation

| Read this | To learn |
|---|---|
| [Architecture](docs/architecture.md) | How the parts work together |
| [API](docs/url-api.md) | Endpoints, errors, limits |
| [Database design](docs/database-design.md) | Tables, keys, indexes |
| [Caching](docs/caching.md) | Guarantees and limits of the cache |
| [Analytics](docs/analytics.md) | How clicks are counted once |
| [Scale Lab](docs/scale-lab.md) | What the simulator shows and leaves out |
| [Benchmarks](docs/benchmark-results.md) | Measured results |
| [Deployment](docs/deployment.md) | One Vercel project with Neon and Redis |
| [Decisions](docs/engineering-decisions.md), [problems](docs/problems-and-solutions.md), [interview preparation](docs/interview-preparation.md), [evolution](docs/architecture-evolution.md) | Why it is built this way |

## Not built yet

Custom-domain management, email verification, password reset, reliable cache invalidation through an outbox, and Swagger documentation.
