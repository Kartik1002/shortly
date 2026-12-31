# URL API and Redirects

Code: [app/server/src/modules/urls](../app/server/src/modules/urls), [redirect](../app/server/src/modules/redirect). Tests: [urls.api.test.ts](../app/server/test/urls.api.test.ts).

## Endpoints

| Endpoint | Success | Main errors |
|---|---|---|
| `POST /api/v1/urls` | 201 | 400 invalid, 409 alias taken, 503 no free code found |
| `GET /api/v1/urls?limit=&cursor=` | 200 | 400 invalid cursor |
| `GET /api/v1/urls/:code` | 200 | 403, 404, 410 deleted |
| `PATCH /api/v1/urls/:code` | 200 | 400, 403, 404, 409 version conflict or expired, 410 deleted |
| `DELETE /api/v1/urls/:code` | 204, also when repeated | 403, 404 |
| `GET /:code` | 302 or 307 | 404, 410 |

All `/api/v1` routes need `Authorization: Bearer <token>` and return 401 without a valid one. **Registration and login do not exist yet.** Until then, `npm run token -- you@example.com` creates a user and prints a one-hour token.

Links on a custom domain need `?domain=links.example.com`, because a code is only unique within its domain. Without it, the platform domain is used.

```bash
TOKEN=$(npm run -s token -- you@example.com)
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

Each change is one SQL statement, and PostgreSQL runs each statement as its own transaction. The `UPDATE` checks owner and version while it writes, so nothing can slip in between. An explicit transaction becomes necessary with idempotency keys (F4), where two tables must change together.

## The redirect path

```text
GET /abc
 1. Could "abc" be a code?     no  -> 404, no I/O
 2. Hostname -> domain         platform: from configuration; custom: memory for 60 s, else PostgreSQL
 3. domain + code -> link      Redis, else PostgreSQL
 4. Check status and expiry    404 or 410
 5. 302/307 + Location
```

Nothing is recorded about the click. Analytics will be asynchronous (F10).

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
