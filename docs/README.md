# MacroScan architecture

MacroScan records portions of packaged food for one person. The diagrams cover
the Phase 3 preview. The [specification](../SPEC.md) also describes
future changes. See the [architecture decision log](ADL.md) for the reasons
behind the current boundaries.

## C4 level 1. System context

The owner identifies a package, reads its label and logs a portion. Packaged search sends a name or barcode to Open Food Facts. With a server key, a missing, unavailable or incomplete barcode result triggers an exact barcode search in USDA Branded Foods. Generic search sends a name and selected food ID to USDA when configured. A manual entry needs no external lookup.
The owner controls where a copied table goes.

```mermaid
---
config:
  c4:
    c4ShapeMargin: 60
    c4ShapeInRow: 2
---
C4Context
  title MacroScan and its owner
  System_Ext(chat, "Optional chat app", "Receives only what the owner pastes")
  Person(owner, "Owner", "Uses a phone or desktop browser")
  System(app, "MacroScan", "Identifies packages and records portions")
  System_Ext(network, "Tailscale", "Private access and split DNS")
  System_Ext(off, "Open Food Facts", "Public product catalog")
  System_Ext(usda, "USDA FoodData Central", "Generic and branded food data")
  Rel(owner, app, "Logs food")
  Rel(owner, chat, "Pastes")
  Rel(app, off, "Looks up products")
  Rel(app, usda, "Generic search and barcode fallback")
  Rel(app, network, "VPN")
  UpdateLayoutConfig($c4ShapeInRow="2")
```

## C4 level 2. Containers

The browser decodes camera frames locally. The UI and API share one origin
at either private URL. Tailscale Serve forwards encrypted traffic to Caddy.
The Node service and [host recovery command](recovery.md) share a local
ledger outside the static directory. Restore requires the service to stop. Local development can use the loopback server directly.

```mermaid
---
config:
  c4:
    c4ShapeMargin: 60
    c4ShapeInRow: 2
---
C4Container
  title MacroScan request path
  Container(web, "Browser", "React and ZXing WASM", "Scan and preview")
  Container(serve, "Private listener", "Tailscale Serve", "Forwards TCP")
  Container(proxy, "HTTPS proxy", "Caddy", "TLS and origin checks")
  ContainerDb(device, "Device cache", "IndexedDB", "Labels, days, Recents and pending additions")
  ContainerDb(db, "Ledger", "SQLite", "Product revisions, entries and receipts")
  Container(recovery, "Host recovery", "Node.js CLI", "Daily backup and offline restore")
  ContainerDb(bundle, "Private backup", "SQLite and JSON", "Verified snapshots")
  Container(server, "App server", "Node.js and Hono", "Assets and API")
  System_Ext(off, "Open Food Facts", "Product and nutrients")
  System_Ext(usda, "USDA FoodData Central", "Generic and branded food data")
  Rel(web, device, "Cache views and queue additions")
  Rel(web, serve, "HTTPS")
  Rel(serve, proxy, "Raw TCP")
  Rel(proxy, server, "Loopback HTTP")
  Rel(server, db, "SQL")
  Rel(recovery, db, "Snapshot or replace")
  Rel(recovery, bundle, "Write or verify")
  Rel(server, off, "HTTPS")
  Rel(server, usda, "HTTPS with server key")
  UpdateLayoutConfig($c4ShapeInRow="2")
```

## Deployment view

The custom name resolves only through the restricted DNS route. The original
private name uses MagicDNS. Both reach the same listener. Public DNS only
participates in certificate validation. See [ADR 006](adr/006-private-https.md)
for the trust boundary and renewal policy.

```mermaid
flowchart TB
  client[Authorized device]
  subgraph private["Private macOS host"]
    relay["DNS relay · UDP and TCP 53"]
    dns["CoreDNS · private address"]
    serve["Tailscale Serve · TCP 443"]
    subgraph loopback["Loopback"]
      proxy["Caddy · TLS on 8443"]
      api["Hono · HTTP on 3001"]
    end
    renew["Certificate job · launchd"]
  end
  client -->|Split DNS query| relay
  relay -->|Port 1053| dns
  client -->|Private HTTPS| serve
  serve -->|Raw TCP| proxy
  proxy -->|Validated request| api
  renew -->|Request custom certificate| ca["Let's Encrypt"]
  renew -->|Publish and remove TXT| zone["Netlify DNS"]
  ca -->|Check DNS proof| zone
  renew -->|Fetch fallback certificate| ts["Tailscale CLI"]
  renew -->|Install certificates| proxy
```

## Deployment checks

1. On an authorized device, confirm the custom name resolves to the private
   address with and without an exit node. Check both URLs for a valid
   certificate and confirm that each loads the scanner.
2. Look up a known barcode without saving it. Confirm the browser can load
   the scanner WASM and that a request to `POST /api/lookup` with a foreign
   origin gets HTTP 403.
3. Outside the private network, check that public DNS returns no address
   for the custom name. Verify that the LAN cannot reach the app, proxy
   or private resolver. Confirm public forwarding remains disabled.
4. Check the renewal job's last exit status and certificate expiry. Confirm
   the temporary challenge record was removed. Keep logs and identifiers
   out of public issue reports.

## C4 level 3. Server components

The HTTP adapter checks request boundaries. The domain validates labels and
computes amounts without opening files or making network requests. The
browser uses the same calculation code for previews. The server recomputes
each entry before storing it.

```mermaid
---
config:
  c4:
    c4ShapeMargin: 60
    c4ShapeInRow: 2
---
C4Component
  title Components in the app server
  Container(proxy, "HTTPS proxy", "Caddy")
  Component(codes, "Barcode rules", "domain/barcode.ts", "GTIN aliases")
  Component(routes, "HTTP adapter", "server/app.ts", "Request checks")
  Component(provider, "Catalog adapter", "adapters/off.ts", "Maps label data")
  Component(fdc, "USDA adapter", "adapters/usda.ts and branded.ts", "Generic foods and exact barcode matches")
  System_Ext(usda, "USDA FoodData Central")
  Rel(routes, fdc, "Generic lookup or branded fallback")
  Rel(fdc, usda, "HTTPS with server key")
  Component(products, "Product revisions", "server/products.ts", "Look up and append labels")
  Component(store, "Ledger store", "server/ledger.ts", "Save and read")
  System_Ext(off, "Open Food Facts")
  ContainerDb(db, "Ledger", "SQLite")
  Component(domain, "Nutrition rules", "domain/ledger.ts", "Portions")
  Rel(proxy, routes, "HTTP")
  Rel(routes, products, "Check before catalog requests")
  Rel(products, db, "SQL")
  Rel(routes, codes, "Validate")
  Rel(routes, provider, "Lookup")
  Rel(routes, store, "Save or read")
  Rel(store, domain, "Calculate")
  Rel(store, db, "SQL")
  Rel(provider, off, "HTTPS")
  UpdateLayoutConfig($c4ShapeInRow="2")
```

## How a retry works

A lost response can make a successful save look like a failure. The browser
saves the request and snapshot in IndexedDB before sending a cached portion,
manual food or repeat. Pending additions survive a reload. A retry uses
the original mutation key and entry ID so the server can return the original
receipt. Product changes, edits, undo and target updates still require the
original tab for retries. A restore separates older drafts for manual review.

```mermaid
sequenceDiagram
  actor Owner
  participant UI as Browser
  participant Local as IndexedDB
  participant API as Hono
  participant DB as SQLite
  Owner->>UI: Log a cached food
  UI->>Local: Persist snapshot and request
  Local-->>UI: Committed locally
  Note over UI,Local: Wait for connectivity if offline
  UI->>API: PUT /api/entries/{id} with mutation key
  API->>API: Validate label and resolve portion
  API->>DB: Insert entry and receipt in one row
  alt New entry
    DB-->>API: Inserted
    API-->>UI: Saved snapshot
  else Duplicate key or entry ID
    API->>DB: Read receipt by key
    DB-->>API: Original request and snapshot if present
    API-->>UI: Same snapshot or 409 on conflict
  end
  UI->>Local: Remove acknowledged addition or flag rejection
  UI->>API: GET /api/days/{date} after success
  API-->>UI: Entries and totals for the selected local date
```

## Code and data boundaries

- [Domain rules](../src/domain/ledger.ts) define the input schemas, snapshots,
  serving calculations, totals and Markdown export.
- [UI use cases](../src/ui/Ledger.tsx) handle entry, preview, retry and copying.
  The [scanner](../src/adapters/scanner.ts) owns the camera stream.
- [Device storage](../src/storage/offline.ts) keeps day snapshots, Recents
  and additions. The [service worker](../scripts/worker.js) caches only
  static assets listed by the production build.
- [HTTP routes](../src/server/app.ts) coordinate the catalog adapter and
  [SQLite store](../src/server/ledger.ts). The store currently combines
  persistence with the save and read use cases.
- [Startup](../src/server/main.ts) connects the Hono server, network client
  and SQLite driver. Vite and Panda run at build time.

The service has no user accounts. Anyone with access can read or append entries.
Host and origin checks do not identify individual people. Restrict network
access before storing personal data. See [setup](../README.md).
