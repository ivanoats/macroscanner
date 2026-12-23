# MacroScan

[![DeepSource](https://app.deepsource.com/gh/ivanoats/macroscanner.svg/?label=code+coverage&show_trend=true&token=mtjlN1FCYsQJoU6Gg8G5zuA8)](https://app.deepsource.com/gh/ivanoats/macroscanner/)

MacroScan is a single-user scanner and SQLite food log. Scan a package to
fill the nutrition form from Open Food Facts, or choose **Manual food**.
Review the match and adjust your portion before saving.
See [SPEC.md](SPEC.md) for the roadmap.

## Architecture and design

- [C4 diagrams and save sequence](docs/README.md)
- [Architecture decision log and ADRs](docs/ADL.md)
- [Release scope and test plan](SPEC.md)

The React client uses [Verdant](https://verdant-design.org/) button, input and
card recipes with system light, dark and high contrast preferences. Panda CSS
generates the styles at build time. Edit `panda.config.ts` and `src/ui/`. The
generated `styled-system/` directory stays out of version control.

## Scan a package

The scanner and typed lookup fill in the available values. Check the reference
amount first. A 330 mL can may have values per 100 mL with 330 mL selected
as your portion. If the serving is unknown, choose your own portion. Missing
values stay blank. If units conflict or are unclear, choose the correct unit
from the package before logging.

With `USDA_API_KEY` set, the server tries USDA Branded Foods when Open Food
Facts has no match, is unavailable or lacks a usable basis or any of the four
required nutrient values. Both the search result and the detail record must
match the normalized barcode. If several records match, compare their serving
sizes and nutrients with your package and choose one. MacroScan keeps each
record separate. You can still complete a partial label manually.

A scan never saves food automatically. Choose **I checked the package label**
only after comparing it. Editing nutrition values marks the entry as a manual
correction and retains the source barcode. Adjusting the portion keeps the
original source. A second scan asks before replacing an edited form.

## Reuse a saved product

MacroScan saves complete matches in SQLite. Equivalent UPC and EAN scans share
one product. Generic USDA foods use the FoodData Central ID. Each device
checks the host for the latest version on lookup. A saved match avoids a
request to either food provider. A miss or outage is never cached. If a
provider fails during a lookup, a match is saved only when you log it.

For an unknown package, choose **Enter label for** the scanned number, fill
in the label and log a portion. Logging also saves a selected match, correction
or confirmation. Other devices get it on their next lookup. Earlier entries
keep their original facts. If another device changed the product first,
look it up again to compare the labels before submitting.

Use **Refresh product** to request fresh catalog data. Compare the saved and
proposed values, then select a label. Only logging the replacement changes
the saved product. Undoing a log removes the entry and keeps the product.

## Log offline

Open MacroScan online over HTTPS or localhost first. On iPhone, use
**Add to Home Screen** and open that copy online. Look up the labels and
visit the days you want available there. Each browser keeps its own data.
The service worker saves the app and barcode decoder. IndexedDB stores
labels, days, Recents and pending additions.

When disconnected, scan a saved barcode, repeat a recent portion or use
**Manual food**. Keep the saved label facts and confirmation unchanged.
Product changes, edits, undo and targets need a connection. A cached day
shows its last refresh time and partial totals. An unseen day has unknown
totals. Use **Copy partial day** while additions are pending.

Keep the app open when reconnecting, reopen it or tap **Retry save**.
Each retry uses the original entry ID, date and receipt key. Cancel an
unsent entry directly. If delivery is uncertain, retry to check the receipt
before undoing a repeat. Review rejected drafts and re-enter them with
current facts. After a host restore, compare earlier drafts against the
restored ledger before discarding them.

**Clearing site data can erase unsent entries.** Device copies are outside
the host backup. Wait for the pending list to clear before switching devices.

## Log a portion

Select the date, enter the serving size in grams or milliliters and fill in all
four values for that serving. Enter zero where the label says zero. Choose a
multiplier or enter your own portion, review the preview and tap **Log item**.
On a second device, open the same server and date and tap **Refresh**. **Copy
day** fetches the latest entries before preparing a Markdown table.

## Find a packaged food by name

In **Find a product**, enter a food or brand such as “Three Bridges egg bites”
and tap **Search**. Choose the matching variety, check the serving and
nutrition facts against the package, then tap **Log item**.

Only submitted search terms go to Open Food Facts for search. Selecting
a match retrieves its label using the catalog code. You do not need a
barcode in hand. For foods without a catalog match, use **Manual food**.

## Find generic foods without a barcode

Choose **Generic foods · USDA** under **Search in**. Search for “bananas”
or “scrambled eggs” and select the preparation that matches your meal.
The form starts with values per 100 g. Enter the weight you ate or choose
a USDA portion when available. A multiplier applies to the selected weight.
Review the values and fill in any blanks before logging. Edits to the food
name or nutrition values are recorded as manual corrections.

The host needs a [FoodData Central API key](https://fdc.nal.usda.gov/api-guide/).
Set `USDA_API_KEY` in the server process environment and restart the service.
Keep the key out of Git and client builds. Without it, packaged search,
barcode lookup and manual entry still work. Submitted generic searches and
selected food IDs go to USDA. Branded fallback sends equivalent barcode
forms and exact-match food IDs to USDA. FoodData Central data are public domain (CC0).

Use this version or newer to restore backups containing branded USDA foods.
Their snapshots include the normalized barcode as well as the USDA food ID.

## Repeat a portion

Choose a date and tap **Repeat** next to a recent food. This immediately logs
the last portion on the selected date using the saved facts and verification.
**Undo repeat** on that row reverses just that addition, even after a reload.
If a request times out, retry in the same tab to reuse the original request.
After a reload, check the day before adding the food again.

Recents shows the last eight distinct foods in logging order, with three
visible initially. Until there is a product catalog, the app groups by
zero-padded barcode or, for manual labels, by name and original label facts.
It does not check the provider for changes when repeating.

## Edit a logged portion

Tap **Edit** on a logged item to change the quantity, unit or ledger date.
Check the preview and tap **Save changes**. The ledger opens the destination
day. Calculations use the original saved label. The food, verification,
source and capture time stay unchanged. **Cancel** discards an unsaved draft.

**Undo edit** restores the previous portion and date as a new revision.
It applies to the last edit in the current tab until reload, provided that
revision is still current. **Undo repeat** removes the repeated entry itself.

If another device changed the item, compare your draft with the current
entry, then refresh before editing again. If a response is lost, use
**Retry edit** in the same tab. It reuses the original request.

## Set daily targets

Under **Daily totals**, tap **Set targets**. Enter calories in kcal and
protein, carbs and fat in grams. Set any combination and tap **Save targets**.
Use **Edit targets** to change them. A blank field removes its target.
Zero stays visible as an explicit target. The bars fill up to each positive
target and the numbers always show the full amount logged.

One set of targets applies to every date and device using this ledger.
Changing it leaves food history and **Copy day** exports unchanged. Tap
**Refresh** to see changes from another device. If a save conflicts, review
the saved values beside your draft. **Cancel** keeps the saved values.
**Replace targets** saves your entire draft, including any blank fields.

Editing saved entries and saving targets require a connection to the server.
Replacing a food and deleting arbitrary entries are still planned.

## Copy food logs into chat

Start with **Copy day** and paste the Markdown table into your chat.
Later, **Copy new entries** fetches the day again and includes only additions
with their subtotal. If a previously copied entry changed, moved or disappeared,
use **Copy day** again to replace the previous snapshot for that date.

MacroScan remembers copied entry IDs and revisions per date in this browser.
It cannot tell whether you pasted the text. Start with **Copy day** when
switching browsers, clearing site data or starting a new chat. If automatic
copying fails, select and copy the displayed text before tapping **I copied it**.

Use **Copy item** on a logged row for a single portion. If a refresh fails
or a save is unconfirmed, **Copy partial day** includes only the visible
entries. Both options leave the day's copy history unchanged.

## Back up and restore

Run `npm run backup` on the host to write a verified SQLite and JSON bundle.
Only committed changes are included. Check every device for pending saves.
Preview an import with `npm run restore -- /path/to/ledger.json`.
See [Backup and recovery](docs/recovery.md) for daily scheduling, off-host
storage, confirmed replacement and rollback.

## Run locally

Use Node.js 24.12 or later and npm. Tested with Node.js 26.15 and npm 11.

```sh
npm ci
npm run build
npm run migrate
npm start
```

The server also initializes the database on startup. It uses
`./data/macro-scan.db` by default. Keep the database and backups outside the
served `dist/` directory and out of Git. Set `LEDGER_PATH` to change the
database location. Anyone who can reach this service can read and change
entries, so restrict access before sharing the URL.

When opening an older ledger, the server creates a private backup alongside
it before migrating to version 5. A version 4 ledger gets a `.v4-<uuid>.db`
backup. The same naming convention applies to versions 1 through 3. SQLite
retains entries, edits and deletion receipts and records each change to
daily targets separately. The product cache starts empty and fills on lookup.
Older builds cannot open version 5. Rolling back
to the backup would omit all subsequent writes.

Open [the local preview](http://127.0.0.1:3001). Use this exact origin. Try
typing `3017620422003` or allow the camera and scan a package. Rebuild after
client changes and restart after server changes.

The browser downloads the bundled ZXing reader on first scan. Camera frames stay
on the device. The server sends barcode candidates to
[Open Food Facts](https://world.openfoodfacts.org/) for lookup and to USDA for optional branded fallback. Product data
comes from Open Food Facts contributors under the
[Open Database License](https://world.openfoodfacts.org/data).

## Run checks

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Playwright starts a separate loopback server on port 3187. Set CHROMIUM_PATH to
use an existing Chromium executable. Browser tests feed generated barcodes into
a canvas video stream and intercept lookup requests. Server tests use provider
fixtures. Browser tests use an in-memory ledger. The restart test uses a
temporary SQLite file.

### Code coverage

Run `npm run test:coverage` to generate `coverage/lcov.info`. The badge tracks
Vitest coverage across the TypeScript source. React Testing Library exercises the
ledger and lookup flows in jsdom. Scanner tests simulate camera and decoder
responses. Aim for about 80% coverage across the app. Playwright
runs separately. Only pushes to `main` report coverage to DeepSource using
GitHub Actions OIDC. Pull requests run the tests without upload credentials.

## Verify on iPhone

For an existing deployment with Caddy, use the
[deployment checks](docs/README.md#deployment-checks). The commands below
are for a new installation using Tailscale Serve alone. Running them on the
Caddy host could replace its TCP forwarding rule.

Use a host with Tailscale installed and signed in. Check existing Serve routes
and owner-only tailnet access before exposing this single-user preview. Leave
Funnel disabled. Once approved, use the host's actual HTTPS origin without a
trailing slash.

```sh
tailscale serve status
APP_ORIGIN=https://scanner.example.com npm start
```

From another terminal on that host, run
`tailscale serve --bg http://127.0.0.1:3001`. Check the reported origin matches
APP_ORIGIN. The server checks Host and Origin. Use the HTTPS URL for this
configuration.

- [ ] Verify Safari loads the tailnet URL without a certificate warning. Confirm
      access fails outside the allowed devices.
- [ ] Tap Scan barcode and allow the rear camera. Scan a grocery package and
      compare digits, name and brand to the label.
- [ ] Check that the camera indicator clears after a match, cancellation and
      backgrounding.
- [ ] Deny camera permission and look up the same digits manually.
- [ ] Record iPhone model, iOS version, barcode format and results here.

## Verification record

On December 17, 2026, the local Hono endpoint returned Nutella for EAN-13
`3017620422003` through a live Open Food Facts request. Chromium decoded
generated EAN-13, EAN-8, UPC-A and UPC-E images with same-origin WASM, one
lookup per scan and stopped video tracks. ZXing reported the UPC-A sample as its
equivalent EAN-13. The tests compare canonical GTINs.

On December 17, 2026, the owner reported that an iPhone scan over the private
HTTPS URL correctly identified Franz English Muffins. The phone model, iOS
version and barcode format were not recorded.

The HTTPS check returned HTTP 200 with a valid certificate and a successful
product lookup.
