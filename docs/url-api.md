# API and Redirects

Code: [server/src/modules/urls](../server/src/modules/urls), [redirect](../server/src/modules/redirect). Tests: [urls.api.test.ts](../server/test/urls.api.test.ts).

## Endpoints

| Endpoint | Success | Main errors |
|---|---|---|
| `POST /api/v1/urls` | 201 | 400 invalid, 409 alias taken, 503 no free code found |
| `GET /api/v1/urls?limit=&cursor=` | 200 | 400 invalid cursor |
| `GET /api/v1/urls/:code` | 200 | 403, 404, 410 deleted |
| `PATCH /api/v1/urls/:code` | 200 | 400, 403, 404, 409 version conflict or expired, 410 deleted |
| `DELETE /api/v1/urls/:code` | 204, also when repeated | 403, 404 |
| `GET /:code` | 302 or 307 | 404, 410 |
| `GET /api/v1/urls/:code/analytics` | 200 | 400, 403, 404 |
| `GET /api/v1/analytics` | 200 | 400 |
| `GET /health` | 200 while the process runs | |
| `GET /ready` | 200 | 503 without PostgreSQL or while shutting down |

Reports are described in [analytics.md](analytics.md). Everything under `/api/v1` except the account endpoints needs `Authorization: Bearer <token>`.

### Accounts

| Endpoint | Success | Main errors |
|---|---|---|
| `POST /api/v1/auth/register` | 201 | 400, 409 email taken |
| `POST /api/v1/auth/login` | 200 | 401 |
| `POST /api/v1/auth/refresh` | 200 | 401, 409 another tab was faster |
| `POST /api/v1/auth/logout` | 204 | |
| `POST /api/v1/auth/logout-all` | 204 | 401 |
| `GET /api/v1/auth/me` | 200 | 401 |

Register, login and refresh return an access token for 15 minutes and set the refresh token as an `HttpOnly` cookie. After logging out, an access token that was already issued still works until it expires.

For scripts, `npm run -s token -- you@example.com` prints a 15-minute token and creates the account if needed.

### Creating a link only once

Send an `Idempotency-Key` header, such as a UUID. If the answer gets lost, repeat the request with the same key: you get the first link again, with `Idempotency-Replayed: true`. Keys last 24 hours. Using a key for a different request returns 422.

### Rate limits

| Caller | Default |
|---|---|
| Without a valid token | 60 requests per minute and IP address |
| Free plan | 120 per minute |
| Pro plan | 1,200 per minute |
| Login and registration | 10 per minute and IP address |
| Login | also 10 per 15 minutes and account |

Over the limit you get 429 with `Retry-After`. Limits are shared through Redis. Without Redis each process counts for itself. Redirects have no limit in the application.

There is no way to buy the Pro plan. It is a column in `users`, and a change takes up to 15 minutes to reach the token.

### Errors

```json
{ "error": { "code": "ALIAS_TAKEN", "message": "This alias is already in use", "requestId": "3f0c…" } }
```

Quote the `requestId` (also in the `X-Request-Id` header) to find the matching log lines. Unexpected errors never contain internal details.

### Example

Links on a custom domain need `?domain=links.example.com`, because a code is only unique within its domain. Without it, the platform domain is used.

```bash
TOKEN=$(npm run -s token -- you@example.com | tail -1)
curl -X POST localhost:3000/api/v1/urls -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"destinationUrl":"https://example.com","alias":"my-sale","redirectStatus":307}'
```

## Rules

- **Destinations** must be `http` or `https`, without a username or password, at most 2,048 characters, and not on Shortly's own hostname. The parsed and normalized URL is stored, so tricks like `JaVa\tScRiPt:` do not get through.
- **Aliases** share one namespace with generated codes. Some words, such as `api`, are reserved.
- **Deactivate** with `PATCH {"status":"DISABLED"}`, and reactivate with `"ACTIVE"`.
- **Deleted** links keep their row, so nobody can take over an old code.
- **Expired** links come back only with a new `expiresAt`.
- **Editing safely:** send the `version` you last read. If someone changed the link since, you get 409.

### 404 or 410?

| Situation | Status | Why |
|---|---|---|
| Never existed | 404 | Unknown |
| Disabled | 404 | Can come back, so not "gone" |
| Expired or deleted | 410 | Tells crawlers to stop asking |

### Where are the transactions?

Each change is one SQL statement, and PostgreSQL runs each statement as its own transaction. The `UPDATE` checks owner and version while it writes, so nothing can slip in between. Creating a link with an idempotency key uses an explicit transaction, because the key and the link must be saved together.

## The redirect path

```text
GET /abc
 1. Could "abc" be a code?     no  -> 404, no I/O
 2. Hostname -> domain         platform: from configuration; custom: memory for 60 s, else PostgreSQL
 3. domain + code -> link      Redis, else PostgreSQL
 4. Check status and expiry    404 or 410
 5. 302/307 + Location
```

After the response, the click goes to a Redis Stream without waiting. See [analytics.md](analytics.md).

### Why optimize it separately from the management API?

| | Redirect | Management API |
|---|---|---|
| Who waits | Every visitor | The link owner |
| Expected traffic | Very high, read-only | Low, reads and writes |
| Data needed | 5 columns by exact key | Full rows, lists, ownership |
| Slightly old data | Acceptable for a short time | Not acceptable for edits |
| If Redis fails | Must keep working | Not affected |

So the redirect skips authentication and body parsing, reads only the columns it needs, and is the only path that reads the cache. The API always reads PostgreSQL. Separate code also means they could later be deployed and scaled separately.

**Why `302` and `Cache-Control: no-store`?** Browsers may remember a `301` indefinitely. Edits would not reach those visitors, and their clicks could not be counted. `307` is like `302` but guarantees that a `POST` stays a `POST`.
