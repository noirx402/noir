# Noir API (`sdk/noir-api`)

A self-hostable REST gateway in front of Noir's Soroban contracts. Apps that
aren't written in JavaScript, or that want **API keys, scopes, rate limits and
managed webhooks**, call this instead of using
[`@noirx402/agent-sdk`](../agent-sdk) directly.

It is **non-custodial**: it never sees a secret key. Writes are two calls:
`prepare` returns an unsigned transaction, your user's wallet (or your agent
key) signs it, and `submit` sends it.

## Run it

```bash
npm run setup                                         # builds the SDK, installs deps
npm run build
npm run keygen -- my-shop --scopes read,write,webhooks
#   → prints noir_sk_xxxxxxxx_… once; only its SHA-256 hash goes in keys.json
npm start                                             # :8787, Noir Testnet by default
```

Configuration is environment variables; see [`.env.example`](.env.example).
To revoke a key, set `"disabled": true` on its record in `keys.json` and restart.

## Authenticate

```bash
curl https://your-noir-api.example/v1/devices/$DEVICE_HASH \
  -H "Authorization: Bearer noir_sk_xxxxxxxx_…"
```

`X-API-Key: noir_sk_…` also works. Keys carry scopes:

| Scope | Allows |
|---|---|
| `read` | network, devices, policies, balances, payment checks, events |
| `write` | `transactions/prepare` and `transactions/submit` |
| `webhooks` | create, list and delete webhook subscriptions |

Every response carries `X-RateLimit-Limit` / `X-RateLimit-Remaining`; over the
limit you get `429` with `Retry-After`.

## Endpoints

Amounts are **decimal strings in the asset's smallest unit** (1 XLM = `"10000000"`).
Device hashes are the 64-hex SHA-256 Noir registers for an NFC tag.

| Method & path | Scope | Returns |
|---|---|---|
| `GET /v1/health` | none | `{ ok: true }` |
| `GET /v1/network` | read | RPC URL, passphrase, contract IDs |
| `GET /v1/devices/:hash` | read | `{ deviceHash, owner, policy, escrowBalance }` or 404 |
| `GET /v1/devices/:hash/policy` | read | `{ agent, maxAmount, asset, expiresAt, periodSecs, periodCap }` or 404 (`periodCap` `"0"` = no daily limit) |
| `GET /v1/devices/:hash/period?agent=` | read | `{ agent, remaining, resetsAt }` left in today's window; `null` with no daily limit |
| `GET /v1/wallets/:address/devices` | read | `{ devices: [hash…] }` |
| `GET /v1/merchants/:address/pending?token=C…` | read | `{ pending, count }` in that token |
| `POST /v1/payments/check` | read | `{ ok: true }` or `{ ok: false, reason }` |
| `GET /v1/events?fromLedger=&cursor=&limit=` | read | `{ events, cursor, latestLedger }` |
| `POST /v1/transactions/prepare` | write | `{ xdr, networkPassphrase, operation }` |
| `POST /v1/transactions/submit` | write | `{ hash }` once confirmed |
| `POST /v1/webhooks` | webhooks | subscription incl. `secret` (shown once) |
| `GET /v1/webhooks` | webhooks | this key's subscriptions |
| `DELETE /v1/webhooks/:id` | webhooks | `{ deleted: true }` |

### Check, then pay

```bash
curl -X POST $API/v1/payments/check -H "Authorization: Bearer $KEY" \
  -d '{"deviceHash":"…","agent":"G…","asset":"C…","amount":"10000000"}'
# {"ok":false,"reason":"over_limit"}
```

Refusal reasons: `no_agent`, `wrong_agent`, `wrong_asset`, `invalid_amount`,
`over_limit`, `expired`, `insufficient_escrow`.

### Writes: prepare → sign → submit

```bash
curl -X POST $API/v1/transactions/prepare -H "Authorization: Bearer $KEY" -d '{
  "source": "G…agent",
  "operation": { "kind": "authorize", "deviceHash": "…", "merchant": "G…",
                 "asset": "C…", "amount": "10000000" }
}'
# → { "xdr": "AAAA…" }  sign it with the source account, then:
curl -X POST $API/v1/transactions/submit -H "Authorization: Bearer $KEY" -d '{"xdr":"<signed>"}'
```

`operation.kind` is one of `authorize` (agent), `claim` (merchant),
`registerAgent`, `revokeAgent`, `fundEscrow`, `defundEscrow` (device owner).
`source` must be that acting account.

### Webhooks

```bash
curl -X POST $API/v1/webhooks -H "Authorization: Bearer $KEY" \
  -d '{"url":"https://shop.example/noir","types":["payment.authorized"],"merchant":"G…"}'
```

Each delivery is `POST {"subscription":"wh_…","event":{…}}` with
`X-Noir-Signature: t=<unix>,v1=<hmac-sha256>`. Verify it with
`verifyWebhookSignature(secret, rawBody, header)` from the SDK, reject anything
older than 5 minutes, and dedupe on `event.id` (delivery is at-least-once).
Webhook URLs must be public `https://` targets; private and loopback addresses
are refused. The host name is resolved again on every delivery, every address
it returns must be public (private, loopback, link-local/metadata, CGNAT,
benchmarking, NAT64 and other reserved ranges are refused), and the connection
goes to the address that was checked, so a re-pointed name can't reach an
internal service. Redirects aren't followed. A key can hold 20 webhooks. All
subscriptions share one event watcher.

## Payment-request relay

When a Noir card is tapped on a phone that doesn't hold its agent key, the
payment has to be signed on the card owner's phone. The relay carries the
request there and the answer back. It **holds no keys, signs nothing and moves
no money**: it stores signed requests in memory for about a minute and forwards
them. Turn it off with `NOIR_RELAY=false`.

The relay routes don't use API keys. Each caller proves who it is with a Stellar
signature instead:

| Route | Who | Proof |
|---|---|---|
| `POST /v1/relay/requests` | merchant | the request body is a `SignedPaymentRequest` signed by its `merchant` key |
| `GET /v1/relay/requests/:id` | merchant | the id (unguessable, 128-bit) |
| `GET /v1/relay/devices/:hash/requests` | owner's phone | `X-Noir-Owner`, `X-Noir-Timestamp`, `X-Noir-Signature` over `noir-relay:poll\n<hash>\n<ts>` |
| `POST /v1/relay/requests/:id/result` | owner's phone | the same headers over `noir-relay:result\n<id>\n<ts>`; body `{ "status": "paid", "txHash" }` or `{ "status": "declined", "reason" }` |

`X-Noir-Owner` must be the card's owner or its agent, read from
`device_registry` and `agent_registry` on-chain (cached for 30 seconds; an
unregistered card isn't cached), and the timestamp must be within 60 seconds.
Each signature is accepted once: sign a fresh timestamp for every call. `relayAuthHeaders(secret, action, subject)`
in the SDK builds the headers. The relay checks the merchant's signature,
network, expiry and nonce, but the owner's phone checks them all again: it
never trusts the relay. A `paid` result is a transaction hash the merchant can
look up on-chain; the relay can't fake a payment. The merchant's phone does
look it up, and shows the payment only when that transaction called
`payment_escrow.pay` or `authorize` for this card, merchant, token and amount.
One transaction hash settles one request.

The relay stores only the fields the merchant signed (anything else in the
body is dropped) and refuses bodies over 2 KB.

Limits: 20 open requests per card and 3 per (merchant key, card); 240 relay
calls per minute per client (an IPv4 address or an IPv6 /64) and 20,000 per
minute for all clients together. Gaian routes: 60 per minute per client, 3,000
overall; account set-up 10 per wallet per hour and 200 new Gaian users per hour
for the whole gateway. Gaian requests are also single-use signatures.

### Client addresses behind a proxy (`NOIR_TRUST_PROXY_HOPS`)

Per-client limits key on the caller's address. With `NOIR_TRUST_PROXY_HOPS=0`
(the default) that is the TCP peer; behind a load balancer every caller would
share the balancer's address, so set it to the number of proxies in front that
**append** to `X-Forwarded-For` (one load balancer = 1). The gateway then takes
the entry that many places from the right, the one your outermost trusted proxy
wrote.

Get it right: set too high, the gateway reads an entry the client wrote itself
and anyone can pick their own rate-limit key; set it when the port is also
reachable directly (not only through the proxy), and a direct caller can send
any `X-Forwarded-For` it likes. So set it only when the gateway is reachable
through the proxy alone, and only to the number of proxies that append (a CDN
in front of a load balancer = 2). Proxies that overwrite the header instead of
appending, or a `Forwarded` header, aren't supported.

## Errors

```json
{ "error": { "code": "contract_refused", "contractError": "DuplicateAuth", "message": "…" } }
```

| Status | `code` |
|---|---|
| 400 | `invalid_request` |
| 401 / 403 | `unauthorized` / `insufficient_scope` |
| 404 | `not_found`, `device_not_found`, `agent_not_found` |
| 422 | `contract_refused` (+ `contractError`, the contract's own error name) |
| 429 | `rate_limited` |
| 502 | `upstream_error` (Soroban RPC or Gaian; details go to the server log only) |

## Limits

This is a reference gateway: keys live in a JSON file, rate-limit buckets are
in memory (one process), and webhook delivery isn't queued across restarts.
Put it behind TLS. For several replicas, move keys, buckets and subscriptions
to a shared store.

## Develop

```bash
npm test        # auth, scopes, rate limits, validation, webhooks, relay, Gaian, security hardening
npm run typecheck
```
