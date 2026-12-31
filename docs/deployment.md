# Deployment

| Part | Host | Configuration |
|---|---|---|
| Website | Vercel | [client/vercel.json](../client/vercel.json) |
| API and worker | Render | [render.yaml](../render.yaml) |
| Redis | Render Key Value | [render.yaml](../render.yaml) |
| PostgreSQL | Neon | [migrations](../packages/database/prisma/migrations) |

**Status:** These files are prepared but have **not been deployed**. An older version of the API, without accounts and analytics, is running on Neon Functions. See [below](#the-neon-functions-version).

**Why Render?** The worker must run all the time, and the API should be close to Redis. Render offers a web service, a worker and Redis on one private network. Any host that can do the same works too; the application is plain Node.js.

The web service, worker and Redis plans in `render.yaml` cost money. Check [Render's prices](https://render.com/pricing) first.

## 1. Neon

1. Test the migration on a branch, never on production first:
   ```bash
   neon checkout test-migration --create --env .env.local
   npm run db:migrate
   ```
2. Copy two connection strings: pooled (with `-pooler`) for the app and direct for migrations. Use `sslmode=verify-full`.
3. Render runs `npm run db:migrate` before each release. If it fails, the old version keeps running.

The migration `20261231120000_auth_and_analytics` drops the column `click_events.user_agent`. No version of Shortly has ever written to that column.

## 2. Render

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

## 3. Vercel

1. Import the repository and set **Root Directory** to `client`.
2. Set `API_ORIGIN` to the API address, for example `https://shortly-api.onrender.com`. It is read **during the build**, so redeploy after changing it.
3. Deploy, register an account, create a link and open it.

Vercel can cache forwarded responses that allow it. The API sends `Cache-Control: no-store`, so personal data is never cached there.

## 4. After every deployment

- `/ready` returns 200
- Register, log in, reload the page, log out
- Create a link, open it, change it, open it again
- The click appears in the analytics within a few seconds (this proves that the worker runs)
- Logs contain request IDs and no tokens or cookies

## Operations

| Situation | What to do |
|---|---|
| Clicks do not appear | Check the worker's logs, then `XLEN clicks` in Redis. A growing number means the worker is not keeping up. |
| Dead letters (`XLEN clicks:dead`) | Read the `reason`, fix the cause, then run `npm run replay:dead` |
| Suspected cache problem | Set `URL_CACHE_ENABLED=false`. Redirects then read PostgreSQL. |
| Bad release | Roll back in Render. Migrations only move forward, so keep them compatible with the previous version. |
| More API servers | Total connections are servers × `DATABASE_POOL_MAX` + 3 per worker |

**Not set up:** monitoring and alerts, automatic database backups beyond Neon's restore window, and a CI pipeline.

## The Neon Functions version

[neon.ts](../neon.ts) can still deploy the API to Neon Functions, which was our first deployment. It is **not recommended for this version**:

- Neon offers no Redis and no permanently running worker, so there would be no analytics.
- Neon's guidance says that `X-Forwarded-For` is not a trustworthy client address there. All anonymous callers would share one limit, so one person could block logins for everyone.

Delete the function once Render is running.
