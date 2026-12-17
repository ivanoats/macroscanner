# ADR 005. Use Hono for the HTTP interface

Status is accepted. This record documents the framework choice already in use.

## Context

MacroScan serves a browser app and a small JSON API from one Node.js process.
Every write needs the same request checks. A barcode lookup also needs an
external HTTP client, while a ledger write needs SQLite. We want to test both
routes with fixtures without opening a network port.

## Decision

Use [Hono on Node.js](https://hono.dev/docs/getting-started/nodejs).
[Startup](../../src/server/main.ts) opens SQLite, injects the store and Fetch
client into [createApp](../../src/server/app.ts), then binds the Node adapter
to loopback. Hono routes requests and serves the compiled assets from
`dist/`. Shared middleware checks the host, origin and request headers.
Route-specific body limits cap the size of incoming payloads.

For example, a barcode request enters `POST /api/lookup`. The route passes the
digits and format to the barcode validator. The catalog adapter queries Open
Food Facts. The route turns the result into an HTTP response. Neither module
needs a Hono context.

## Alternatives

- **Node's HTTP module** would remove the framework dependency. We would own
  path matching, request body limits and static file handling. Each of those
  would need its own tests.
- **Express** provides routing, middleware and static serving. Hono's Fetch
  request and response model fits our existing catalog client, and
  [app.request](https://hono.dev/docs/guides/testing) lets the current tests
  exercise middleware directly. We had no Express integration to preserve.

## Consequences

The [route tests](../../src/server/app.test.ts) can inject a fake provider.
The [ledger tests](../../src/server/ledger.test.ts) can reopen a temporary
database and replay the same HTTP request. Browser tests still exercise
the real Node adapter and static files.

We maintain Hono and its Node adapter as runtime dependencies. Network
access controls remain a [deployment responsibility](001-private-origin.md).
The SQLite driver and file storage still require a compatible host. Revisit
this choice if the runtime changes or the HTTP adapter starts to dictate
nutrition calculations or storage policy.
