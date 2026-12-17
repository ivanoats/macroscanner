# ADR 001. Serve one private origin

Accepted with an amendment. [ADR 006](006-private-https.md) updates the
original proxy rule below. Each browser session still uses one origin.
The proxy now validates the custom origin before translating it for Hono.

## Context

The phone needs a secure camera context. The ledger has no login, and the
owner wants to keep camera images and daily entries private.

## Decision

Use one private HTTPS origin for the client and API. Forward requests to Hono
on loopback. Limit access to the owner's devices. Decode frames in the browser
and send only the barcode and format for lookup. The server queries Open Food
Facts using barcode candidates.

## Consequences

Direct remote access requires a network connection to the private service.
A proxy must preserve the configured host and browser origin. Keep public
forwarding off. A successful scan verifies product identity only.
