# Architecture

Shortly is one Express application and one website. They run in one Vercel project and use PostgreSQL and Redis. How this could grow is described in [architecture-evolution.md](architecture-evolution.md).

## Overview

```mermaid
flowchart TB
  subgraph Vercel[One Vercel project, one domain]
    W[Next.js website]
    A[Express API]
  end
  R[(Redis<br/>cache, rate limits, click stream)]
  subgraph Neon
    P[(PostgreSQL<br/>source of truth)]
  end
  B[Link owner] -- "pages" --> W
  B -- "/api/*" --> A
  V[Visitor] -- "GET /abc" --> A
  A <--> R
  A <--> P
```

On Vercel, the API also stores clicks, after it has sent the redirect. On a server that runs all the time, a separate worker does this (`npm run worker`). Both use the same code. See [analytics.md](analytics.md#without-a-permanent-worker).

| Part | Responsibility | If it fails |
|---|---|---|
| Website | Pages only, no business logic | Redirects and the API keep working |
| API | Accounts, links, redirects, reports | The service is down |
| Click storage (API or worker) | Moves clicks from Redis to PostgreSQL | Clicks wait in Redis |
| Redis | Cache, shared rate limits, click queue | Redirects read PostgreSQL; limits apply per process; new clicks are lost |
| PostgreSQL | All permanent data | Cached links keep redirecting for up to 5 minutes; everything else returns 503 |

## Inside the API

```mermaid
flowchart LR
  Q[Request] --> ID[Request ID and log] --> H{Path}
  H -- "/api" --> S[Security headers, CORS] --> T[Read token] --> L[Rate limit] --> C[Controller] --> SV[Service] --> RP[Repository] --> DB[(PostgreSQL)]
  H -- "/:code" --> RD[Redirect service] --> CA[(Redis cache)]
  CA -. miss .-> DB
```

Controllers translate HTTP, services hold the rules, and repositories hold the SQL. [app.ts](../server/src/app.ts) is the only file that connects them.

## Redirect

```mermaid
sequenceDiagram
  actor V as Visitor
  participant A as API
  participant R as Redis
  participant P as PostgreSQL
  participant K as Worker
  V->>A: GET /abc
  A->>R: cached?
  alt miss
    A->>P: read one row by primary key
    A-)R: store
  end
  A-->>V: 302 Location
  A-)R: add click to stream (not awaited)
  K->>R: read a batch
  K->>P: store events and daily totals
  K->>R: acknowledge
```

The visitor never waits for analytics. Details: [caching.md](caching.md), [analytics.md](analytics.md).

## Login

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant P as PostgreSQL
  B->>A: email and password
  A->>P: create session (hash of refresh token)
  A-->>B: access token (15 min) + HttpOnly cookie (30 days)
  B->>A: requests with the access token
  Note over A: checked without a database read
  B->>A: refresh, with the cookie
  A->>P: replace the hash only if it matches
  A-->>B: new access token and new cookie
```

If an old refresh token comes back, someone has a copy, and the whole session ends. The website forwards `/api/*` to Express, so the browser sees one site and the cookie stays first-party.

## Connections and shutdown

- Each API process keeps at most `DATABASE_POOL_MAX` connections (10), the worker 3. The app uses Neon's pooled address, migrations use the direct one.
- A request waits at most 5 seconds for a connection, then gets 503.
- On `SIGTERM`, `/ready` starts to fail, running requests finish, and then connections close. After 10 seconds the process stops anyway. The worker finishes its batch, and unfinished clicks go to the next worker.
- `GET /health` says the process is alive. `GET /ready` also checks PostgreSQL. Neither checks Redis, because the service works without it.
