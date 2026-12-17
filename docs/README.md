# MacroScan architecture

MacroScan records portions of packaged food for one person. The diagrams cover
the working Phase 1 preview. The [specification](../SPEC.md) also describes
future changes. See the [architecture decision log](ADL.md) for the reasons
behind the current boundaries.

## C4 level 1. System context

The owner identifies a package, reads its label and logs a portion. A lookup
sends a barcode to Open Food Facts. A manual entry needs no external lookup.
The owner controls where a copied table goes.

```mermaid
C4Context
  title MacroScan and its owner
  Person(owner, "Owner", "Uses a phone or desktop browser")
  System(app, "MacroScan", "Identifies packages and records portions")
  System_Ext(off, "Open Food Facts", "Public product catalog")
  System_Ext(chat, "Optional chat app", "Receives only what the owner pastes")
  Rel(owner, app, "Scans and logs food")
  Rel(app, off, "Looks up a barcode", "HTTPS")
  Rel(owner, chat, "Pastes a daily table", "Markdown")
  UpdateLayoutConfig($c4ShapeInRow="2")
```

## C4 level 2. Containers

The browser processes camera frames locally. The home host serves the compiled
client and API at one origin. SQLite lives outside the static directory. Only
the Node process opens it. The private proxy provides HTTPS on the network.
For local development the browser connects to the loopback server directly.

```mermaid
C4Container
  title MacroScan runtime
  Person(owner, "Owner")
  System_Boundary(ms, "MacroScan") {
    Container(web, "Browser", "React and ZXing WASM", "Scan and preview")
    Container(proxy, "Private proxy", "Tailscale Serve", "Terminates HTTPS")
    Container(server, "App server", "Node.js and Hono", "Assets and API")
    ContainerDb(db, "Ledger", "SQLite", "Stores entries and retry receipts")
  }
  System_Ext(off, "Open Food Facts", "Product identity")
  Rel(owner, web, "Uses")
  Rel(web, proxy, "Loads assets and calls API", "HTTPS")
  Rel(proxy, server, "Forwards requests", "Loopback HTTP")
  Rel(server, db, "Reads and inserts", "SQL")
  Rel(server, off, "Looks up code", "HTTPS")
  UpdateLayoutConfig($c4ShapeInRow="2", $c4BoundaryInRow="1")
```

## C4 level 3. Server components

The HTTP adapter checks request boundaries. The domain validates labels and
computes amounts without opening files or making network requests. The
browser uses the same calculation code for previews. The server recomputes
each entry before storing it.

```mermaid
C4Component
  title Components in the app server
  Container(client, "Browser", "React")
  Container_Boundary(api, "Node.js process") {
    Component(routes, "HTTP adapter", "server/app.ts", "Request checks")
    Component(codes, "Barcode rules", "domain/barcode.ts", "GTIN aliases")
    Component(provider, "Catalog adapter", "adapters/off.ts", "Matches product identity")
    Component(store, "Ledger store", "server/ledger.ts", "Save and read")
    Component(domain, "Nutrition rules", "domain/ledger.ts", "Portions")
  }
  ContainerDb(db, "Ledger", "SQLite")
  System_Ext(off, "Open Food Facts")
  Rel(client, routes, "Calls API")
  Rel(routes, codes, "Checks barcode")
  Rel(routes, provider, "Requests match")
  Rel(routes, store, "Saves or reads")
  Rel(store, domain, "Computes snapshot or totals")
  Rel(store, db, "Executes SQL")
  Rel(provider, off, "Fetches identity")
  UpdateLayoutConfig($c4ShapeInRow="3")
```

## How a retry works

A lost response can make a successful save look like a failure. The browser
retains the pending request while the tab stays open. On a retry the server
checks the stored request before returning the original snapshot.

```mermaid
sequenceDiagram
  actor Owner
  participant UI as Browser
  participant API as Hono
  participant DB as SQLite
  Owner->>UI: Log item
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
  UI->>API: GET /api/days/{date} after success
  API-->>UI: Entries and totals for the selected local date
```

## Code and data boundaries

- [Domain rules](../src/domain/ledger.ts) define the input schemas, snapshots,
  serving calculations, totals and Markdown export.
- [UI use cases](../src/ui/Ledger.tsx) handle entry, preview, retry and copying.
  The [scanner](../src/adapters/scanner.ts) owns the camera stream.
- [HTTP routes](../src/server/app.ts) coordinate the catalog adapter and
  [SQLite store](../src/server/ledger.ts). The store currently combines
  persistence with the save and read use cases.
- [Startup](../src/server/main.ts) connects the Hono server, network client
  and SQLite driver. Vite and Panda run at build time.

The service has no user accounts. Anyone with access can read or append entries.
Host and origin checks do not identify individual people. Restrict network
access before storing personal data. See [setup](../README.md).
