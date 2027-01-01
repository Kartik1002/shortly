# Click Analytics

Code: [modules/clicks](../server/src/modules/clicks), [worker.ts](../server/src/worker.ts), [modules/analytics](../server/src/modules/analytics). Tests: [clicks.test.ts](../server/test/clicks.test.ts).

```text
GET /abc --> 302 sent --> Redis Stream "clicks" --> worker --> PostgreSQL
                                                      |
                                      after 5 failures --> "clicks:dead"
```

**Why not `UPDATE links SET clicks = clicks + 1`?** Every visitor would wait for a database write, and all clicks on a popular link would queue for the same row lock.

## What we store

| Field | Example | Note |
|---|---|---|
| `id` | UUIDv7 | Created before publishing; identifies duplicates |
| `domainId`, `shortCode` | | Which link |
| `occurredAt` | | Time of the redirect |
| `referrer` | `news.example` | Hostname only. The full address can contain private data. |
| `deviceType` | `mobile` | desktop, mobile, tablet, bot or unknown, guessed from the user agent |

We do not store IP addresses, full user agents or cookies. Bots are counted and shown as a device type. `HEAD` requests are not counted.

## Each click counts at most once

Redis delivers each message **at least once**. The worker may therefore see it again, for example if it crashes after saving but before acknowledging.

One SQL statement makes this harmless:

1. Insert the events with `ON CONFLICT (id) DO NOTHING`.
2. Add **only the rows that were really inserted** to the daily totals.

Both happen or neither does. A second delivery inserts nothing, so it adds nothing.

```text
save + add up  -->  crash  -->  delivered again  -->  0 new rows  -->  0 added  -->  acknowledged
```

### Where clicks can still be lost

The guarantee starts when Redis has accepted the event. Before that, we do not wait:

- Redis is unreachable at that moment, or the API crashes just after the redirect.
- Redis loses its memory without having saved to disk.
- More than about one million clicks are waiting, and the oldest are dropped.

We accept this because a redirect must never fail or wait because of statistics. Do not use these numbers for billing.

## Failures

| Failure | What happens |
|---|---|
| Worker crashes | Its messages stay pending. Another worker takes them over. |
| PostgreSQL is down | The worker stops reading and waits. Attempts do not count, so an outage creates no dead letters. |
| One bad event in a batch | The batch is repeated one by one, so the others succeed. |
| The same event keeps failing | Up to 5 attempts with waits of 5, 10, 20 and 40 seconds, then it moves to `clicks:dead`. |
| Unreadable message | Moves to `clicks:dead` at once, because retrying cannot help. |

After fixing the cause, `npm run replay:dead` puts dead letters back into the queue. Event IDs keep this safe.

**Redis eviction:** the stream has no expiry. Use a `volatile-*` policy, so that a full Redis removes cache entries and not clicks.

## Without a permanent worker

Vercel runs code only while it handles requests. There, the API does the worker's job itself ([background-clicks.ts](../server/src/modules/clicks/background-clicks.ts)):

1. Send the redirect.
2. Add the click to the same Redis Stream.
3. Store everything that is waiting, with the same worker code.

The visitor does not wait for steps 2 and 3. Clicks that arrive during step 3 share one further run, so a busy link still writes in batches.

If step 3 fails, the click stays in Redis. The next redirect or the daily job tries again. With little traffic, a failed click can therefore wait up to a day.

## Reports

| Endpoint | Returns |
|---|---|
| `GET /api/v1/analytics` | All your links, plus the 10 most visited |
| `GET /api/v1/urls/:code/analytics` | One link |

Both accept `from`, `to` (inclusive UTC days, at most 366) and `interval` (`day`, `week`, `month`). The default is the last 30 days.

```json
{ "from": "2026-03-01", "to": "2026-03-02", "interval": "day", "totalClicks": 2,
  "series": [{ "start": "2026-03-01", "clicks": 2 }, { "start": "2026-03-02", "clicks": 0 }],
  "devices": [{ "value": "mobile", "clicks": 2 }],
  "referrers": [{ "value": "direct", "clicks": 2 }] }
```

Reports read only the daily totals (`url_analytics`, `click_breakdowns`), never the raw events. A week or month that starts before `from` contains only the days inside the range.

## Known limitations

- Raw events are kept for ever. A retention period is not implemented.
- Days are UTC, not the owner's time zone.
- The overview reads the totals of all the owner's links. For an owner with very many links, a table with totals per owner would be faster.
