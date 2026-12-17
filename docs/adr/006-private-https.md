# ADR 006. Serve a custom HTTPS name on a private network

Accepted on December 17, 2026. This amends the proxy and origin rules in
[ADR 001](001-private-origin.md).

## Context

The owner wants a memorable address for the phone scanner. The browser needs
a trusted HTTPS connection for camera access. MacroScan has no sign-in, so
anyone who can reach it can read the ledger and append entries. The custom
name must work on authorized devices even when they use an exit node.

## Decision

Keep the existing private URL as a fallback. Serve the same application at
both names. At either URL, the browser loads the UI and calls the API on
the same origin. Hono continues to trust one configured `APP_ORIGIN`.

### Name resolution

Restrict a Tailscale split DNS route to the custom hostname. Enable the route
for exit-node clients and leave global DNS unchanged. On the macOS host,
`launchd` binds UDP and TCP port 53 to the private interface address. A relay
passes queries to CoreDNS on that address at port 1053. CoreDNS answers with
the host's private IPv4 address. It does not provide general recursion.

### Request handling

Tailscale Serve forwards raw TCP from port 443 to Caddy on loopback port 8443.
Leave Funnel off. Caddy terminates TLS, checks that the TLS server name and
HTTP host agree, and proxies to Hono on loopback port 3001.

- For the original name, preserve the request host and origin.
- For the custom name, reject requests other than GET and HEAD unless
  `Origin` exactly matches the custom HTTPS origin. Only then translate a
  matching origin and the upstream `Host` to the values Hono expects.
  Rewriting every origin would defeat the cross-origin write check.

[Hono](../../src/server/app.ts) still checks the host on every request and
the origin, JSON content type and application header on API mutations.
Both paths use the [same SQLite ledger](002-sqlite.md).

### Certificate lifecycle

The renewal job uses lego and the Netlify CLI to prove domain control to
Let's Encrypt with a temporary DNS-01 TXT record. It checks public DNS for
the challenge and removes the matching record afterward. No public A, AAAA
or CNAME record points to MacroScan. The certificate name is visible in
public certificate transparency logs.

The job checks both certificates at login and every 12 hours. Tailscale
supplies the fallback certificate. When a certificate changes, the job
validates the Caddy configuration, restarts Caddy and probes both names.

## Alternatives

- Direct HTTPS with Tailscale Serve remains simpler for a single private URL.
  Aliasing that name alone would leave the custom name off the certificate.
- A public reverse proxy would expose the unauthenticated ledger unless we
  added a separate access control layer.

## Consequences

Restrict network access to trusted devices. Keep the host signed in, the
private network connected and the Netlify CLI authenticated. Monitor
certificate expiry and renewal failures. A private address change requires
updating the split DNS route, socket bindings, relay and CoreDNS together.
The fallback bypasses custom DNS but still depends on Caddy and the host.

Keep deployment values, network identifiers, certificates, credentials and
recovery instructions on the host. Use the [deployment checks](../README.md#deployment-checks)
after changing routing or renewing certificates.
