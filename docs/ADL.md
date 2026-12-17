# Architecture decision log

These decisions describe the current MacroScan preview. Each record explains
the constraint, the choice and a consequence to verify when changing it.

| ID | Decision | Status |
| --- | --- | --- |
| [001](adr/001-private-origin.md) | Serve one private origin | Amended by 006 |
| [002](adr/002-sqlite.md) | Share one SQLite ledger | Accepted |
| [003](adr/003-labels.md) | Save label snapshots with explicit units | Accepted |
| [004](adr/004-verdant.md) | Generate Verdant styles at build time | Accepted |
| [005](adr/005-hono.md) | Use Hono for the HTTP interface | Accepted |
| [006](adr/006-private-https.md) | Serve a custom HTTPS name on a private network | Accepted |

For a change in direction, add a numbered record and link the old decision to
its replacement. Update the [C4 views](README.md) if a boundary moves.
