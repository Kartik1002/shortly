# Deployment

The website and the API run together in **one Vercel project** on one domain. PostgreSQL is on Neon, Redis comes from the Vercel Marketplace or another provider.

| Path | Goes to |
|---|---|
| `/api/...` | Express API (`server`) |
| `/`, `/login`, `/register`, `/links`, `/analytics`, `/scale-lab` | Website (`client`) |
| `/abc` and other possible short codes | Express API, which redirects |

The configuration is in [vercel.json](../vercel.json). It uses [Vercel Services](https://vercel.com/docs/services), which is in beta.

**Status:** Live at https://shortly-lovat-rho.vercel.app. On 2027-01-01, registration, login, link creation, redirects and click analytics worked there: 60 test visits produced 60 recorded clicks. The maintenance route rejected a request without its secret. An older version of the API was deployed on Neon Functions. See [below](#the-neon-functions-version).

## 1. Import the project

1. Push the repository to GitHub, GitLab or Bitbucket.
2. In Vercel, choose **Add New > Project** and select the repository.
3. Keep **Root Directory** at the top folder, not `client` or `server`. The framework must be **Services**.
4. Do not press Deploy yet: the first deployment goes straight to production.

## 2. Environment variables

Add the contents of `.env.vercel` (**Import .env**), for **Production** only. The file contains secrets, so Git ignores it.

| Variable | Needed | Meaning |
|---|---|---|
| `DATABASE_URL` | Yes | Neon, pooled (`-pooler` in the host) |
| `DATABASE_URL_UNPOOLED` | Yes | Neon, direct. Used for migrations during the build |
| `JWT_SECRET` | Yes | Signs logins; at least 32 characters |
| `CRON_SECRET` | Yes | Protects the daily maintenance; at least 16 characters |
| `REDIS_URL` | For analytics | Without it there are no click analytics and no cache, and each server instance counts rate limits alone |

Also check that **Enable access to System Environment Variables** is on. The API learns its public address from them. Without them, short links do not work.

**Previews** have no database settings, so their API does not work. To use previews, create a separate Neon branch and add its values for **Preview**. Never give previews the production database.

## 3. Redis

1. In the project, open **Storage** and add a Redis database, ideally in Singapore.
2. Connect it to **Production**. The app needs the variable name `REDIS_URL` and a `redis://` or `rediss://` address, not an HTTP address.
3. Set the eviction policy to `volatile-lru` if the provider allows it, so a full cache cannot push out waiting clicks.

You can also add Redis after the first deployment. Redeploy afterwards.

## 4. Deploy

Press **Deploy**. A production build runs new migrations first. If one fails, the build stops and the old version stays online.

The next production build runs `20261231120000_auth_and_analytics`. It adds tables and drops the column `click_events.user_agent`, which no version has ever written to. To test a migration first, use a Neon branch:

```bash
neon checkout test-migration --create --env .env.local
npm run db:migrate
```

## 5. Check

- `https://YOUR-DOMAIN/ready` returns `{"status":"ok"}`
- Register, log in, reload the page, log out
- Create a link, open it, change it, open it again
- The click appears in the analytics within a few seconds
- `https://YOUR-DOMAIN/api/cron/maintenance` returns 401 in the browser
- Logs contain request IDs and no tokens or cookies

## What differs on Vercel

- **No permanent worker.** After each redirect, the API stores the waiting clicks in the background. See [analytics.md](analytics.md#without-a-permanent-worker).
- **Clean-up runs once a day** (20:00 UTC) instead of every hour. Expired links stop working on time anyway, because each redirect checks the date.
- **Region:** `sin1` (Singapore), next to the Neon database. Change `regions` in `vercel.json` if the database moves.
- **Client addresses:** Vercel overwrites `X-Forwarded-For`, so visitors cannot fake their address to avoid rate limits.
- **New website pages** must be added to `rewrites` in `vercel.json` and to `RESERVED_ALIASES`. A test fails if you forget.

### Your own domain

Add it under **Settings > Domains** and redeploy. Short links then use the shortest production domain. To choose another one, set `PUBLIC_BASE_URL` and `PLATFORM_HOSTNAMES`.

### Try the build locally

`npx vercel build` shows what Vercel will build. On Windows it needs permission to create symbolic links (Developer Mode).

## Operations

| Situation | What to do |
|---|---|
| Clicks do not appear | Is `REDIS_URL` set? Search the logs for "Storing clicks failed", then check `XLEN clicks` in Redis. A growing number means clicks are not being stored. |
| Dead letters (`XLEN clicks:dead`) | Read the `reason`, fix the cause, then run `npm run replay:dead` |
| Suspected cache problem | Set `URL_CACHE_ENABLED=false`. Redirects then read PostgreSQL. |
| Bad release | Use Instant Rollback in Vercel. Migrations only move forward, so keep them compatible with the previous version. |
| More API servers | Each instance holds up to 5 connections (`DATABASE_POOL_MAX`). Neon's pooler shares them |

**Not set up:** monitoring and alerts, automatic database backups beyond Neon's restore window, and a CI pipeline.

## Alternative: API and worker on Render

[render.yaml](../render.yaml) runs the API, a permanent worker and Redis on Render. Choose this if background work outgrows Vercel. It needs paid plans and has **not been tested on Render**.

1. Push the repository to GitHub, then choose **New > Blueprint** in Render and select it.
2. Enter the values it asks for:

| Variable | Example |
|---|---|
| `DATABASE_URL` | Neon, pooled |
| `DATABASE_URL_UNPOOLED` | Neon, direct |
| `PUBLIC_BASE_URL` | `https://shortly-api.onrender.com` or your short domain |
| `PLATFORM_HOSTNAMES` | The same hostname without `https://` |

3. Check it: `curl https://YOUR-API/ready` must return `{"status":"ok"}`.

`JWT_SECRET` is generated. Changing it logs everyone out until their next refresh, but refresh tokens stay valid.

### Check `TRUST_PROXY_HOPS`

Rate limits for anonymous callers need the real IP address. It comes from `X-Forwarded-For`, which clients can fake. We could not confirm from Render's documentation how many proxies add to this header, so test it:

```bash
curl -si https://YOUR-API/api/v1/urls | grep -i ratelimit-remaining
curl -si -H "X-Forwarded-For: 1.2.3.4" https://YOUR-API/api/v1/urls | grep -i ratelimit-remaining
```

- The second number must be **lower** than the first. If it jumps back up, clients can fake their address: reduce the value.
- Then repeat the first command from another network. It must start near 59. If both networks share one counter, increase the value.

Visitors who use the website arrive through Vercel, which adds another proxy. With a value that is safe for direct callers, website users may share limits. The stricter solution is one domain for both, for example `app.sho.example` and `api.sho.example`, with the browser calling the API directly. Password guessing is also limited per account, which does not depend on the address.

The website stays on Vercel as its own project: set **Root Directory** to `client` and `API_ORIGIN` to the API address. `API_ORIGIN` is read during the build.

## The Neon Functions version

[neon.ts](../neon.ts) can still deploy the API to Neon Functions, which was our first deployment. It is **not recommended for this version**:

- Neon offers no Redis and no permanently running worker, so there would be no analytics.
- Neon's guidance says that `X-Forwarded-For` is not a trustworthy client address there. All anonymous callers would share one limit, so one person could block logins for everyone.

Delete the function once the new version is running.
