# API guide

Locally: certificate service port 4002, workflow 4011, delivery 4003. The web app proxies them as `/api/cert`, `/api/workflow`, `/api/delivery`.

Errors: `{ "error": { "code": "...", "message": "..." } }`
Status codes: 401 not signed in, 403 role not allowed, 404 not found, 413 too large, 429 throttled (with a `Retry-After` header).

## Public verification (no login)
`GET /verify/{code}` where `{code}` is the certificate number. The QR code on a certificate is a link to this.

Returns the status `VALID`, `CANCELLED`, `REPLACED` or `NOT_FOUND`. A replaced certificate also gives a safe reference to the new one. No names or phone numbers are returned. Requests are rate-limited. Results are cached in Redis and read from PostgreSQL if Redis is down.

## Partner API (API key)
`POST /partner/verify` with header `x-api-key: <key>`. A missing key gives 401 `API_KEY_REQUIRED`.

- Up to 1,000 certificate numbers per request.
- The response has one result per input, in the same order, including unknown numbers.
- Each key has its own limit. Going over returns 429 with `Retry-After` and does not affect other partners.
- The Partner page in the web app shows a working request.

## Certificate service endpoints (JWT, role checked on the server)
| Method and path | Who |
|---|---|
| POST /auth/demo-login | Demo only |
| GET, POST /state/partners | State |
| POST /state/partners/{id}/rotate, /revoke | State |
| GET /state/certificates/{number} | State |
| POST /state/certificates/{number}/cancel | State |
| GET /state/corrections, POST /state/corrections/{id}/decision | State |
| GET /candidate/certificates | Candidate (own only) |
| GET /candidate/certificates/{id}/download | Candidate (own only) |
| POST /candidate/certificates/{id}/corrections | Candidate (own only) |
| GET /candidate/corrections | Candidate (own only) |
| GET /stream | Live updates (Server-Sent Events) |
| GET /health | Anyone |

## Workflow service endpoints
- Centre: `/centre/batches` (list, upload), `/centre/batches/{id}/submit`
- District officer: `/district/queue`, `/district/batches/{id}/decision`
- Quality: `/quality/queue`, `/quality/batches/{id}/decision`
- State: `/state/batches`, `/state/batches/{id}/decision`, `/state/batches/{id}/overrides`
- Auth: `/auth/demo-users`, `/auth/demo-login`

## Webhook notifications to partners
Sent when a certificate the partner checked is cancelled or replaced.

Headers: `x-skillpass-timestamp` (seconds since 1970) and `x-skillpass-signature`.
The signature is `v1=` followed by the hex HMAC-SHA256 of `timestamp + "." + rawBody`, using the partner's webhook secret.

```js
const crypto = require("crypto");
function valid(rawBody, timestamp, signature, secret) {
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false; // too old: replay guard
  const expected = "v1=" + crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```
Always check against the raw body. Ignore an event id you have already processed.
Retries: 5 seconds doubling to 30 seconds in the demo setup (`WEBHOOK_BACKOFF_*` in `docker-compose.yml`). The production plan uses longer delays, up to a day.