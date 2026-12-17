# MacroScan

Phase 0 tests whether an iPhone can scan packaged foods and identify them through a home server. The preview shows product identity only. The SQLite ledger starts in Phase 1. See [SPEC.md](SPEC.md).

## Run locally

Use Node.js 24.12 or later and npm. Tested with Node.js 26.15 and npm 11.

```sh
npm ci
npm run build
npm start
```

Open [the local preview](http://127.0.0.1:3001). Use this exact origin. Try typing `3017620422003` or allow the camera and scan a package. Rebuild after client changes and restart after server changes.

The browser downloads the bundled ZXing reader on first scan. Camera frames stay on the device. The server sends barcode candidates to [Open Food Facts](https://world.openfoodfacts.org/) for lookup. Product data comes from Open Food Facts contributors under the [Open Database License](https://world.openfoodfacts.org/data).

## Run checks

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Playwright starts a separate loopback server on port 3187. Set CHROMIUM_PATH to use an existing Chromium executable. Browser tests feed generated barcodes into a canvas video stream and intercept lookup requests. Server tests use provider fixtures.

## Verify on iPhone

Use a host with Tailscale installed and signed in. Check existing Serve routes and owner-only tailnet access before exposing this single-user preview. Leave Funnel disabled. Once approved, use the host's actual HTTPS origin without a trailing slash.

```sh
tailscale serve status
APP_ORIGIN=https://scanner.example.com npm start
```

From another terminal on that host, run `tailscale serve --bg http://127.0.0.1:3001`. Check the reported origin matches APP_ORIGIN. The server checks Host and Origin. Use the HTTPS URL for this configuration.

- [ ] Verify Safari loads the tailnet URL without a certificate warning. Confirm access fails outside the allowed devices.
- [ ] Tap Scan barcode and allow the rear camera. Scan a grocery package and compare digits, name and brand to the label.
- [ ] Check that the camera indicator clears after a match, cancellation and backgrounding.
- [ ] Deny camera permission and look up the same digits manually.
- [ ] Record iPhone model, iOS version, barcode format and results here.

## Verification record

On December 17, 2026, the local Hono endpoint returned Nutella for EAN-13 `3017620422003` through a live Open Food Facts request. Chromium decoded generated EAN-13, EAN-8, UPC-A and UPC-E images with same-origin WASM, one lookup per scan and stopped video tracks. ZXing reported the UPC-A sample as its equivalent EAN-13. The tests compare canonical GTINs.

On December 17, 2026, the owner reported that an iPhone scan over the private HTTPS URL correctly identified Franz English Muffins. The phone model, iOS version and barcode format were not recorded.

The HTTPS check returned HTTP 200 with a valid certificate and a successful product lookup.
