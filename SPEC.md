# MacroScan

MacroScan is a single-person, open-source food log for iPhone and desktop. Scan a package, check the label, choose a portion and log it. Tomorrow, tap the same portion in Recents. Copy a day's totals into a chat where you're already tracking home-cooked meals.

**SQLite on the home host owns the ledger.** Both devices use private HTTPS over Tailscale. Each browser loads the UI and calls the API at the same origin. The iPhone can record a cached food while the host is unreachable and send the entry later.

## Release scope

The first release covers packaged foods, manual label entry, recent foods, daily targets, Markdown export, offline logging of known foods and recovery from backup. Open Food Facts (OFF) is the primary provider. USDA FoodData Central is an optional server-side fallback. The app must work without a USDA key.

No subscription, public endpoint, cloud database, application accounts, analytics, ads, workout planning or automatic AI calls. The user decides what to paste into chat. Keep recipes, OCR and AI imports out of the first release.

## User experience

### Log a food

1. Open Today. Show calories, protein, carbs and fat against optional editable targets. Show the selected date, pending count and last successful refresh. Offer Previous, Today and Next. Logging always uses the date shown.
2. Choose Scan, Enter barcode, Search by name, Manual food or a recent portion. Repeat a recent portion in one tap with Undo. Create a new entry ID each time. Repeat uses the previous snapshot. If the current product differs, offer to review it first.
3. For Scan, request the rear camera only after a tap. Use a playsinline video and self-hosted `zxing-wasm/reader`. Accept UPC-A, UPC-E, EAN-8 and EAN-13. Keep the decoder's format alongside the digits. Lock on the first valid result, stop every track and show visual feedback. Vibration is optional. Release the camera on cancel, error, navigation or backgrounding. Offer typed entry if permission fails.
4. Show the matched name, brand, source, verification, nutrition basis and serving. Let the user correct the product or choose a different one before logging. Never log on scan alone.
5. Default to one label serving, otherwise 100 g or 100 mL in the known basis. Offer numeric input, compatible units and 0.5×, 1×, 1.5× and 2× of the displayed reference portion. Keep that reference fixed across taps. Show the resulting amount and nutrients before saving.
6. **Log item** records the portion once. Disable repeat submission while saving. **Copy item** works independently and leaves the ledger unchanged. Show a retryable error if neither the device nor the server can persist a write.

Use system fonts, CSS variables, controls at least 44 CSS pixels square, visible focus, accessible names and text status messages. Support large text, keyboard navigation and VoiceOver. Never rely on color or vibration alone.

### Enter or correct a label

Accept a name, optional brand and barcode, values per serving or per 100 g/100 mL, and a measured serving size. For "3 patties (84 g)", enter the printed values once. One patty weighs 28 g. Show the calculation before saving. Keep the original label input and normalized facts together.

A manual food can have no barcode. A failed lookup pre-fills any valid scanned identity. Save the product and barcode mapping together so the next scan works. Ask before replacing a conflicting mapping.

**Confirm against label** records an explicit comparison with the package. A correction creates a new manual revision linked to the prior source. Editing nutrition or serving data clears confirmation until the user confirms again. Provider refreshes may propose changes but cannot overwrite manual or confirmed data. Show the differences and let the user choose.

### Daily targets

One set of daily targets applies to every date in the ledger. Each target
starts unset. Store `kcal` in kilocalories and `protein`, `carbs` and `fat`
in grams. Accept finite nonnegative values. A blank field maps to `null`.
Show actual consumption even above a target. Target changes never alter
food entries, day revisions or Markdown totals.

`GET /api/settings` returns `{ revision, targets }` starting at revision zero.
`PUT /api/settings` takes `{ key, expectedRevision, targets }` with all four
fields, including nulls. Retain the draft on conflict and require an explicit
choice before replacing newer settings.

### Review a day

List entries with time, portion, nutrients and provenance. Allow portion edits, date changes, deletion and undo. Recalculate a portion edit from the saved facts. Replacing a food requires a deliberate selection and a new snapshot. Preserve previous revisions. Undo reverses only the chosen operation.

Store the selected local calendar date separately from the UTC capture instant and IANA time zone. Default to the device's local day. Preserve the recorded date across travel, daylight saving changes, delayed uploads and server restarts. Refresh Today on resume and local midnight without moving a deliberately selected historical date.

## Domain contract

Keep shared TypeScript in `src/domain/` free of browser, database and provider dependencies. Pass time and IDs in from the caller. The following types define the data crossing the client/server boundary.

```typescript
export type BasisUnit = 'g' | 'ml'
export type Measure = { amount: number, unit: BasisUnit }
export type Nutrients = {
  kcal: number
  protein: number
  carbs: number
  fat: number
  fiber?: number
}

export type Provenance = {
  source: 'openfoodfacts' | 'usda' | 'manual' | 'ai_estimate'
  verification: 'unverified' | 'label_confirmed' | 'estimated'
  capturedAt: string
  externalRef?: string
  sourceUpdatedAt?: string
  verifiedAt?: string
  notes?: string
}

export type Barcode = {
  raw: string
  format: 'UPC_A' | 'UPC_E' | 'EAN_8' | 'EAN_13'
  gtin14: string
}

export type Serving = {
  id: string
  label: string
  measure: Measure
  pieces?: { count: number, label: string }
  isDefault?: boolean
}

export type Facts = {
  basis: { amount: 100, unit: BasisUnit }
  nutrients: Nutrients
  densityGPerMl?: number
  original?: { basis: Measure, nutrients: Nutrients, label?: string }
}

export type FoodSnapshot = {
  name: string
  brand?: string
  facts: Facts
  servings: Serving[]
  provenance: Provenance
}

export type FoodItem = FoodSnapshot & {
  id: string
  revision: number
} & (
  | { kind: 'branded', barcodes: Barcode[] }
  | { kind: 'generic', category?: string }
)

export type Portion =
  | { quantity: number, unit: 'g' | 'oz' | 'ml' }
  | { quantity: number, unit: 'serving' | 'piece', servingId: string }

export type LogEntry = {
  id: string
  revision: number
  date: string
  capturedAt: string
  timeZone: string
  food?: { id: string, revision: number }
  snapshot: FoodSnapshot
  portion: Portion
  resolved: Measure
  nutrients: Nutrients
}
```

The snapshot owns the entry's provenance. Never read today's product to render yesterday's nutrients. Capture the source time separately from the time of logging. Link product revisions to their predecessors and preserve provider references when correcting them.

### Calculation rules

- Validate external data, manual input, stored snapshots and API requests at runtime. Required nutrients must be finite and nonnegative. Preserve explicit zero. Keep missing fiber unknown. Incomplete required fields block logging and show the fields to fill. Never invent calories from macros.
- Store energy in kcal and nutrient masses in grams. Use `kcal = kJ / 4.184` and `g = oz × 28.349523125`. Ounces mean mass. Reject fluid ounces until supported explicitly.
- Normalize each printed nutrient with `value × 100 / measuredAmount`. Preserve mass or volume basis. Convert between them only with a positive documented density or equivalent paired measurements for that product. Record the evidence in the revision. Never assume 1 mL weighs 1 g.
- `resolveServing(snapshot, portion)` is the only path from user input to measured amount and scaled nutrients. Resolve servings by stable ID. For pieces, divide the serving measure by its declared count before multiplying. Reject unknown IDs, unsupported units, invalid counts, nonpositive or nonfinite quantities and nonfinite results. Allow at most one default serving.
- Scale each nutrient by `resolved.amount / 100` in the matching basis. Keep full precision through storage and aggregation. Format only at display/export time, with whole kcal and one decimal place for macros. Sum unrounded entries even if displayed rows differ slightly from the displayed total.
- Both providers and manual entry start unverified. Only explicit label confirmation sets `label_confirmed` and `verifiedAt`. Estimates stay marked estimated. Exports include both source and verification.

## Barcode and provider adapters

### Identity

Keep the internal product UUID independent of its identifiers. Store digits as strings. Validate length, symbology and GS1 check digit. Reject all-zero placeholders and unexpected characters. Allow spaces and hyphens as typed separators. Ask which format an ambiguous typed eight-digit code represents.

Expand UPC-E to UPC-A before checking the expanded GTIN and padding. Left-pad valid GTINs to 14 digits for a unique lookup key. Retain raw aliases for display and generate provider candidates in both directions where equivalent. UPC-A `041303001233` and EAN-13 `0041303001233` both map to `00041303001233`. Never collapse different packaging levels just because their suffixes match.

### Lookup sequence

Check the device cache, then SQLite, then OFF, then USDA when configured and needed. Revalidate cached revisions against the host when online. A valid local hit needs no external request. Provide an explicit Refresh action. Coalesce simultaneous requests for the same key.

Return a typed outcome of `found`, `choices` for multiple records requiring selection, `not_found`, `incomplete`, `invalid` or `unavailable`. Preserve per-provider diagnostics without secrets. Timeouts, rate limits and server errors are retryable. Respect Retry-After and bound request duration. Report a definitive miss only when every queried provider reports a miss. Preserve partial fields for review without silently combining providers. Offer manual entry on every unsuccessful path.

**Open Food Facts.** Request `GET https://world.openfoodfacts.org/api/v2/product/{code}.json` server-side with a descriptive application/version and contact User-Agent. Request code, product name, brands, serving text, quantity and units, nutrition basis, nutriments and modification time. Check HTTP status and payload. A 200 with `status: 0` is a miss. Require `status: 1`, matching identity and usable product data for a hit.

Prefer `energy-kcal_100g`, including zero. Otherwise convert `energy_100g` from kJ. Map proteins, carbohydrates, fat and optional fiber from the corresponding normalized fields. Use as-sold values consistently. The suffix alone cannot establish mass versus volume. If ambiguous, ask the user to confirm the label basis. Use a measured serving quantity with a known unit first, then an unambiguous label such as "1 patty (82.7 g)". Preserve the text. Flag conflicting measurements. A 100-unit UI default is never a fabricated label serving.

**USDA generic foods.** With `USDA_API_KEY` configured, let the user select
Generic foods for a name search across Survey (FNDDS), SR Legacy and Foundation.
Fetch details only after selection. Use kcal and grams per 100 g, keep missing
values blank and use USDA gram weights for selectable household measures.
Store the FDC ID as `fdc:<id>` independently of barcode identity. Preserve
attribution across corrections, edits, repeat, export and recovery.

**USDA branded fallback.** With `USDA_API_KEY` configured, search `https://api.nal.usda.gov/fdc/v1/foods/search` for branded foods. Check multiple candidates for an exact normalized `gtinUpc` match. Fetch details by `fdcId` as needed. Require a known basis and matching units. Map nutrient IDs 1008, 1003, 1005 and 1004 to kcal, protein, carbs and fat respectively. Distinguish per-serving label values from normalized values. Save the FDC ID and normalized GTIN separately. Ask the user to resolve conflicting matches.

Keep provider-specific field names in `src/adapters/`. Include provider credits and applicable data license information in About and project documentation.

### Product cache

The current implementation uses canonical GTINs for packages and FDC IDs
for generic foods. A complete first match creates revision 1. A selected
candidate, correction, confirmation or new manual barcode label is committed
alongside the entry using its expected product revision. Revision zero means
no saved match. Stale writes return HTTP 409 without adding an entry. A
refresh never changes a saved product on its own. Prior entries retain their
own snapshots. The standalone product editing route remains planned.

## Runtime and persistence

Build the mobile-first React client with Vite and TypeScript. Run one persistent Node.js process with Hono, serving `dist/` and `/api/` on `127.0.0.1:3001`. Keep SQLite and provider credentials outside the web root. Use `src/ui/` for views, `src/storage/` for IndexedDB, `src/server/` for HTTP and SQLite, and shared pure domain functions on both sides.

### SQLite and HTTP

Use `./data/macro-scan.db` on local disk. Enable foreign keys, use parameterized SQL and versioned migrations, and back up before migrations. Keep product revisions, unique GTIN mappings, entry revisions including deletion markers, settings and mutation receipts. Index entries by ledger date and products by canonical GTIN. Compute totals from active entries. Keep personal data, keys, backups and SQLite sidecar files out of Git.

| Route | Contract |
| --- | --- |
| POST /api/search | Search Open Food Facts by default or USDA generic foods with source usda. Require selection before lookup. |
| POST /api/lookup | Validate a barcode or generic FDC reference. Return the saved revision by default. With `refresh: true`, compare new candidates with the saved product. |
| PUT /api/products/{id} (planned) | Create, correct or confirm a product and its aliases atomically |
| GET /api/days/{date} | Return active entries, totals and a day revision |
| GET /api/recent | Return recent distinct foods and last portions |
| PUT /api/entries/{id} | Create, edit or restore an entry from a specific revision |
| DELETE /api/entries/{id} | Record a deletion with the expected revision |
| GET /api/settings | Return targets and settings revision |
| PUT /api/settings | Validate and save targets against the expected revision |

Generate UUIDs on the client for new entities and each intended mutation. Use an idempotency key and expected revision on writes. In one transaction, check the receipt, validate the expected revision, recompute derived values from the snapshot, persist the change and save the result. An identical retry returns the original result. Reusing a key with different content or submitting a stale revision returns 409. Show both versions before resolving a conflict. Never silently overwrite a newer edit.

### Offline behavior

Ship a manifest, icons and a versioned service worker. Cache the shell and local decoder assets after first load. Never serve stale API responses through the service worker. Store known products, recently viewed days and pending additions in IndexedDB. Mark cached days with their last refresh time. An uncached day has unknown totals.

Offline users can log cached foods and repeat previous portions. Keep product changes, edits to synced entries and settings online-only for the first release. Allow canceling an unsent addition. If delivery is uncertain, reconcile its receipt before applying an undo.

Persist the complete snapshot, local date, entry ID and mutation key before showing a pending save. Retry on launch, resume, reconnect and manual retry. Reuse the same IDs after a lost response. Merge by entry ID so a pending row and its server copy count once. Remove pending work only after acknowledgment or explicit cancellation. Keep rejected changes visible for correction. Warn that clearing site storage can lose unsent entries.

### Backup and restore

Provide a host-side daily consistent SQLite backup and versioned JSON export/import for portability. Include revisions, barcode mappings, settings, provenance and mutation receipts. Exclude secrets. Keep backups private and outside the served directory. Document copying them to separate storage. Show pending entries before export because a server backup cannot include unsent work.

Restore into a temporary database. Validate schema version, integrity, references, counts and daily totals before replacing the live file. Require explicit confirmation and a rollback copy. Stop writes during the swap. Invalidate stale device caches after restore and require review of outstanding mutations before replay.

The [host recovery commands](docs/recovery.md) write archive format 2 for
ledger schema 5 and accept format 1 / schema 4 backups. The server returns `X-MacroScan-Generation` on API responses.
After a restore, clients must send the current generation on ledger writes.
A stale generation returns HTTP 412. Pause the old tab, review pending changes
and reload before resuming. Keep Markdown copy history separate per generation.

## Markdown for chat

Offer **Copy item**, **Copy day** and **Copy new entries**. Escape pipes, backslashes and embedded line breaks in user and provider text. Use a selectable text fallback when clipboard access fails. Include units, source and verification. Omit private notes, credentials and internal IDs.

```markdown
## MacroScan food log for 2026-12-17

Replace the previous MacroScan snapshot for this date.
Keep meals recorded separately in chat. Macros are in grams.

| Food | Amount | kcal | Protein | Carbs | Fat | Source and verification |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Quinoa patty | 82.7 g | 170 | 9.0 | 18.0 | 7.0 | OFF, label confirmed |
| Greek yogurt | 170 g | 100 | 17.0 | 6.0 | 0.0 | Manual, label confirmed |
| Total | | 270 | 26.0 | 24.0 | 7.0 | |
```

A complete day requires a fresh server read with no pending writes for that day. Allow an explicitly labeled partial copy when offline or pending. Never describe a partial copy as a replacement.

Track the IDs and revisions successfully copied for each date on this device. A full copy resets the baseline. A new-entries copy lists additions since that baseline with a subtotal and an instruction to append. If there is no baseline or an exported row changed, moved or disappeared, offer a fresh full copy. Advance the baseline only after clipboard success or explicit confirmation of manual copying. Copying an individual item leaves the baseline alone. Explain that the app cannot tell whether the text was pasted.

## Deployment and privacy

1. Document supported Node.js and package manager versions. Provide `npm ci`, `npm run build`, `npm run migrate` and `npm start`. Configure a persistent service with launchd on macOS or systemd on Linux. Use the built assets in production.
2. Configure the allowed HTTPS origin and restrict tailnet access to the owner's devices. With no application login, any client granted access can read and modify the ledger. Reject unexpected hosts and cross-origin writes. Require JSON and a custom request header for mutations. Disable permissive CORS.
3. Check `tailscale serve status` before changing routes. For a custom name, follow [ADR 006](docs/adr/006-private-https.md) and preserve raw TCP forwarding to Caddy. For a new Serve-only installation, follow the [iPhone setup](README.md#verify-on-iphone). Keep Funnel disabled and run the [deployment checks](docs/README.md#deployment-checks).
4. Keep the USDA key in server environment configuration. Redact keys, query strings and food log content from logs. Limit outbound lookups to known provider endpoints. Only submitted search terms, selected product identifiers and required request metadata leave the host during search and lookup. Decode camera frames on the device. Bundle the WASM binary locally and serve it as `application/wasm`.

## Implementation and acceptance

Build each phase against this contract. Keep automated tests independent of live providers. Use Vitest for domain logic and HTTP tests with temporary SQLite databases, Playwright for browser workflows and a physical iPhone for camera and Home Screen checks.

| Phase | Exit criteria |
| --- | --- |
| 0. Device feasibility | Validate tailnet HTTPS, local WASM, a real grocery scan and a server-side OFF lookup. Record what was tested on the phone. |
| 1. Ledger | Enter a label, adjust a portion, save to SQLite, reload on a second device and copy a day. |
| 2. Scanning | Ship barcode aliases, provider validation, manual fallback, label confirmation and safe refresh. |
| 3. Daily use | Ship recents, repeat, undo, edits, targets, incremental export and a tested backup round trip. |
| 4. Release | Verify offline replay, conflicts, optional USDA fallback, migration, deployment and recovery. |

### Required regression tests

- **Barcode identity.** Scan the example UPC-A and EAN-13 in both orders. Assert one product. Reject `041303001234` and route `00000000` to manual entry without saving a bogus alias. Test UPC-E expansion separately from EAN-8. Use a valid code with a mocked miss for the unknown-product case.
- **Math.** 418.4 kJ is approximately 100 kcal. One ounce is approximately 28.35 g. Two 82.7 g patties weigh 165.4 g. One piece from three weighing 84 g weighs 28 g. At 82.7 g, a per-100 g profile of 205.56 kcal, 10.88 g protein, 21.76 g carbs and 8.46 g fat displays as 170, 9.0, 18.0 and 7.0. Three entries of 0.4 kcal display a total of 1 kcal.
- **Basis and validation.** Scale 250 mL from a 100 mL profile. Reject grams without a conversion. With 0.8 g/mL, 200 g resolves to 250 mL. Reject negative, zero and nonfinite portions. Accept zero fat, flag missing protein and preserve unknown fiber.
- **Providers.** Cover HTTP 200 with status zero, missing fields, zero kcal, kJ fallback, serving text with and without spaces, conflicting units, timeout, 429, malformed payloads and USDA matches beyond the first result. A missing API key skips USDA. A provider refresh preserves a confirmed correction.
- **History.** Change a product and edit an older portion. Verify the original facts drive the edit. Test local midnight, daylight saving transitions, travel, date moves, undo and deletion. Confirm that concurrent edits produce a visible conflict.
- **Persistence.** Simulate a double tap, repeated decoder callbacks, a lost acknowledgment, restart during offline replay and two independent intentional logs. Verify exactly one entry per intended log. Restore SQLite and JSON backups into empty databases and compare revisions, totals and provenance. Reject a corrupt restore without changing live data.
- **Export.** Compare individual, full and incremental output against fixtures. Cover escaped names, empty days, pending entries, changed rows, clipboard failures and totals computed before rounding.
- **Device.** Test Safari and the installed PWA. Deny camera permission, cancel a scan, scan a real package, save a manual match and rescan offline after closing the app. Reconnect and verify the entry appears once on desktop. Paste Markdown into a chat draft. Inspect network requests for external decoder assets and leaked keys.

Before release, run `npm test`, `npm run typecheck`, `npm run test:e2e` and `npm run build`. Report physical-device and restore checks separately. Document any untested behavior.

## Later work

Consider favorites, copying yesterday's meal and nutrition label OCR after observing daily use. A future recipe model needs ingredient snapshots and measured cooked yield. A future chat import should accept validated JSON, show a preview and require confirmation before recording an AI estimate. Keep the ledger usable without an AI service.

## References

- [GS1 retail barcode guideline](https://ref.gs1.org/guidelines/2d-in-retail/)
- [Open Food Facts API and request identification](https://openfoodfacts.github.io/documentation/docs/Product-Opener/api/)
- [Open Food Facts nutrition fields](https://openfoodfacts.github.io/documentation/docs/Product-Opener/schemas/schemas/product_nutrition/)
- [USDA FoodData Central API guide](https://fdc.nal.usda.gov/api-guide/) and [branded data sources](https://fdc.nal.usda.gov/about-us/)
- [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)
