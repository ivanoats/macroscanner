import { ledgerFetch } from "./ledgerFetch.ts";
import { readProduct, rememberProduct } from "../storage/productCache.ts";
import type { Match } from "../adapters/search.ts";
import { button, card, fieldInput } from "../../styled-system/recipes";
import { Ledger } from "./Ledger.tsx";
import { useRef, useState, useEffect } from "react";
import { barcode, catalogBarcode, type Barcode } from "../domain/barcode.ts";
import type { Product, Result } from "../adapters/off.ts";

function rounded(value: number | undefined) {
  return value === undefined ? "?" : Number(value.toFixed(1));
}
function choiceLabel(product: Product) {
  const { name, brand, gtin14, code, nutrition } = product;
  const { amount, unit, values } = nutrition;
  const basis = amount && unit ? `${amount} ${unit}` : "unconfirmed serving";
  return [
    name,
    brand,
    product.cache ? "Saved label" : "Catalog",
    product.cache?.manual
      ? "Manual"
      : gtin14 || code.startsWith("fdc:")
        ? "USDA"
        : "Open Food Facts",
    code,
    `${rounded(values.kcal)} kcal per ${basis}`,
    `Protein ${rounded(values.protein)} g, carbs ${rounded(values.carbs)} g, fat ${rounded(values.fat)} g`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function App() {
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef<AbortController | null>(null);
  const [generic, setGeneric] = useState(false);
  const provider = generic ? "USDA FoodData Central" : "Open Food Facts";
  const [query, setQuery] = useState("");
  const [missing, setMissing] = useState<Barcode | null>(null);
  const lastLookup = useRef<Barcode | string | null>(null);
  const [choices, setChoices] = useState<Product[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [searching, setSearching] = useState(false);
  const [raw, setRaw] = useState("");
  const [eight, setEight] = useState("");
  const [restored, setRestored] = useState(false);
  const [active, setActive] = useState(false);
  const lookupStatus = useRef<HTMLOutputElement>(null);
  const [message, setMessage] = useState("");
  const [product, setProduct] = useState<Extract<
    Result,
    { status: "found" }
  > | null>(null);
  const length = raw.replace(/[ -]/g, "").length;
  function cancel() {
    setMissing(null);
    setChoices([]);
    setMatches([]);
    setSearching(false);
    session.current?.abort();
    setActive(false);
    setMessage("");
  }
  useEffect(() => {
    function reviewRestore() {
      cancel();
      setRestored(true);
    }
    window.addEventListener("macroscan-restored", reviewRestore);
    function hide() {
      if (document.hidden) cancel();
    }
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", cancel);
    return () => {
      session.current?.abort();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("macroscan-restored", reviewRestore);
    };
  }, []);
  async function search() {
    if (searching || query.trim().length < 2) return;
    cancel();
    setProduct(null);
    const controller = (session.current = new AbortController());
    setSearching(true);
    setMessage(`Searching ${provider}…`);
    const timeout = setTimeout(() => {
      controller.abort();
      setSearching(false);
      setMessage("Search timed out. Please try again.");
    }, 12000);
    controller.signal.addEventListener("abort", () => clearTimeout(timeout), {
      once: true,
    });
    try {
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-MacroScan": "1" },
        body: JSON.stringify({
          query: query.trim(),
          source: generic ? "usda" : "off",
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (data?.status === "disabled") {
        setMessage(
          "USDA search is not configured on this server. Use Manual food or search packaged foods.",
        );
        return;
      }
      if (res.status === 429) {
        setMessage("Please wait a minute before searching again.");
        return;
      }
      if (res.status === 400) {
        setMessage("Try a simpler food or brand name.");
        return;
      }
      if (!res.ok || !Array.isArray(data.items)) throw new Error("Unavailable");
      setMatches(data.items);
      setMessage(
        data.items.length
          ? "Choose a product to review its label."
          : "No matches. Try fewer words or use Manual food.",
      );
    } catch {
      if (!controller.signal.aborted)
        setMessage("Search unavailable. Try again or use Manual food.");
    } finally {
      clearTimeout(timeout);
      if (!controller.signal.aborted) setSearching(false);
    }
  }
  function displayResult(
    result: Result | null,
    response: Response,
    code: Barcode | string,
    refresh: boolean,
  ) {
    if (
      response.ok &&
      result?.status === "choices" &&
      Array.isArray(result.items) &&
      result.items.length > 1
    ) {
      setChoices(result.items);
      setMessage(
        refresh
          ? "Compare the saved label with the catalog. Keep the saved label or choose a replacement to log."
          : "Multiple records match this barcode. Choose the one that matches your package.",
      );
      return;
    }
    if (
      !result ||
      result.status === "choices" ||
      !response.ok ||
      !["found", "incomplete", "not_found", "unavailable"].includes(
        result.status,
      )
    ) {
      setMessage(
        typeof code === "string"
          ? "USDA lookup unavailable. Try again or use Manual food."
          : "Lookup unavailable. Check the barcode and try again.",
      );
      return;
    }
    if (result.status === "found") {
      setProduct(result);
      rememberProduct(result).catch(() =>
        console.warn("Label cache unavailable"),
      );
      setMessage("");
    } else {
      if (
        !refresh &&
        typeof code !== "string" &&
        result.status !== "unavailable"
      )
        setMissing(code);
      setMessage(
        {
          incomplete: "The product record is incomplete.",
          not_found: "No matching product found.",
          unavailable: "Lookup unavailable. Try again.",
        }[result.status],
      );
    }
  }
  async function lookup(code: Barcode | string | null, refresh = false) {
    cancel();
    if (!refresh) setProduct(null);
    if (!code) {
      setMessage("Check the barcode length, format and check digit.");
      return;
    }
    lastLookup.current = code;
    const identity = typeof code === "string" ? code : code.gtin14;
    const local = readProduct(identity);
    if (typeof code !== "string") {
      setRaw(code.raw);
      setEight(code.format);
    }
    setMessage(
      typeof code === "string"
        ? "Loading USDA nutrition…"
        : `Looking up ${code.raw}…`,
    );
    const controller = (session.current = new AbortController());
    const expired = new AbortController();
    const expire = () => expired.abort();
    // Allow for both providers, but not when this device already has a label.
    let timeout = setTimeout(expire, 20000);
    if (!refresh)
      local
        .then((saved) => {
          if (!saved) return;
          clearTimeout(timeout);
          timeout = setTimeout(expire, 5000);
        })
        .catch(() => console.warn("Device lookup unavailable"));
    try {
      const response = await ledgerFetch("lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-MacroScan": "1" },
        body: JSON.stringify({
          ...(typeof code === "string"
            ? { generic: code }
            : { raw: code.raw, format: code.format }),
          ...(refresh ? { refresh: true } : {}),
        }),
        signal: AbortSignal.any([controller.signal, expired.signal]),
      });
      const result: Result | null = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      // The app answers in JSON. A bare 5xx comes from a proxy without a host.
      if (!result && (expired.signal.aborted || response.status >= 500))
        throw new Error("Host unavailable");
      displayResult(result, response, code, refresh);
    } catch {
      const saved = await local;
      if (controller.signal.aborted) return;
      if (saved && !refresh) {
        setProduct(saved);
        setMessage(
          "Offline · showing the last label saved on this device. Log a portion now and reconnect to sync.",
        );
      } else setMessage("Cannot reach the lookup service. Try again.");
    } finally {
      clearTimeout(timeout);
    }
  }
  async function start() {
    cancel();
    setProduct(null);
    setActive(true);
    const controller = (session.current = new AbortController());
    try {
      const { scan } = await import("../adapters/scanner.ts");
      if (controller.signal.aborted) return;
      const code = await scan(video.current!, controller.signal);
      if (code && !controller.signal.aborted) void lookup(code);
    } catch (error) {
      if (controller.signal.aborted) return;
      setActive(false);
      setMessage(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Camera access denied. Enter the digits below."
          : "Scan unavailable. Check camera access and HTTPS or enter the digits below.",
      );
    }
  }
  return (
    <>
      <header>
        <strong>
          <svg
            aria-hidden="true"
            width="30"
            height="30"
            viewBox="0 0 32 32"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          >
            <path d="M3 10V4h6m14 0h6v6m0 12v6h-6M9 28H3v-6M9 11v10m4-10v10m6-10v10m4-10v10" />
            <path d="M15 11v10" />
          </svg>
          MacroScan
        </strong>
      </header>
      {restored && (
        <section role="alert" className={card()}>
          <h2>Ledger restored</h2>
          <p>
            This tab shows old data. Note any pending changes below before
            reloading. Compare them with the restored day before logging
            anything again.
          </p>
          <button
            type="button"
            className={button()}
            onClick={() => window.location.reload()}
          >
            Reload ledger
          </button>
        </section>
      )}
      <fieldset className="layout" disabled={restored}>
        <div>
          <h1>Food log</h1>
          <Ledger
            product={product}
            onProductSaved={(previous, saved) =>
              setProduct((current) => (current === previous ? saved : current))
            }
          />
        </div>
        <aside className={card()}>
          <h2>Find a product</h2>
          <p>Scan a package, enter its digits or search by name.</p>
          <div className="camera">
            <div className="view" hidden={!active}>
              <video ref={video} playsInline muted hidden={!active} />
            </div>
            <button className={button()} onClick={active ? cancel : start}>
              {active ? "Cancel scan" : "Scan barcode"}
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void lookup(
                barcode(
                  raw,
                  length === 8 ? eight : length === 12 ? "UPC_A" : "EAN_13",
                ),
              );
            }}
          >
            <label htmlFor="code">Barcode number</label>
            <div className="row">
              <input
                className={fieldInput()}
                id="code"
                inputMode="numeric"
                autoComplete="off"
                value={raw}
                placeholder="8, 12 or 13 digits"
                required
                onChange={(e) => {
                  cancel();
                  setProduct(null);
                  setRaw(e.target.value);
                  setEight("");
                }}
              />
              <button type="submit" className={button()}>
                Look up
              </button>
            </div>
            {length === 8 && (
              <select
                className={fieldInput()}
                aria-label="Barcode format"
                required
                value={eight}
                onChange={(e) => {
                  cancel();
                  setEight(e.target.value);
                  setProduct(null);
                }}
              >
                <option value="">Choose format</option>
                <option value="EAN_8">EAN-8</option>
                <option value="UPC_E">UPC-E</option>
              </select>
            )}
          </form>
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              return search();
            }}
          >
            <label htmlFor="food-source">Search in</label>
            <select
              id="food-source"
              className={fieldInput()}
              value={generic ? "usda" : "off"}
              onChange={(e) => {
                cancel();
                setGeneric(e.target.value === "usda");
              }}
            >
              <option value="off">Packaged foods · Open Food Facts</option>
              <option value="usda">Generic foods · USDA</option>
            </select>
            <label htmlFor="food-query">
              {generic ? "Generic food name" : "Food or brand name"}
            </label>
            <div className="row">
              <input
                id="food-query"
                type="search"
                className={fieldInput()}
                value={query}
                maxLength={100}
                placeholder={
                  generic
                    ? "Bananas or scrambled eggs"
                    : "Three Bridges egg bites"
                }
                onChange={(e) => {
                  cancel();
                  setQuery(e.target.value);
                }}
              />
              <button
                className={button()}
                type="submit"
                disabled={searching || query.trim().length < 2}
              >
                Search
              </button>
            </div>
            <small>Search sends your words to {provider}.</small>
          </form>
          <output ref={lookupStatus} tabIndex={-1}>
            {message}
          </output>
          {missing && (
            <button
              className={button()}
              type="button"
              onClick={() => {
                const code = missing.candidates[0];
                cancel();
                setProduct({
                  status: "found",
                  name: "",
                  brand: "",
                  code,
                  capturedAt: new Date().toISOString(),
                  manualBarcode: true,
                  proposedFor: 0,
                  nutrition: {
                    unit: "g",
                    amount: undefined,
                    suggestedAmount: undefined,
                    label: "",
                    conflict: false,
                    reference: "serving",
                    values: {
                      kcal: undefined,
                      protein: undefined,
                      carbs: undefined,
                      fat: undefined,
                    },
                  },
                });
              }}
            >
              Enter label for {missing.raw}
            </button>
          )}
          {product && (
            <article className={card()}>
              <small>
                {product.cache?.manual || product.manualBarcode
                  ? "Manual label"
                  : product.code.startsWith("fdc:")
                    ? "USDA FoodData Central"
                    : "Open Food Facts"}{" "}
                · {product.cache?.confirmed ? "Label confirmed" : "Unverified"}
              </small>
              <h2>{product.name}</h2>
              {[product.brand, product.code, product.gtin14]
                .filter(Boolean)
                .join(" · ")}
              {product.cache && (
                <button
                  className={button({ variant: "secondary" })}
                  type="button"
                  onClick={() => lookup(lastLookup.current, true)}
                >
                  Refresh product
                </button>
              )}
            </article>
          )}
          {choices.map((choice) => (
            <button
              key={(choice.cache ? "saved:" : "new:") + choice.code}
              type="button"
              className={`${button({ variant: "secondary" })} food-match`}
              onClick={() => {
                cancel();
                setProduct(choice);
              }}
            >
              {choiceLabel(choice)}
            </button>
          ))}
          {matches.map(({ code, name, brand }) => (
            <button
              type="button"
              key={code}
              className={`${button({ variant: "secondary" })} food-match`}
              onClick={() => {
                lookupStatus.current?.focus();
                return lookup(
                  code.startsWith("fdc:") ? code : catalogBarcode(code),
                );
              }}
            >
              {name} · {brand && `${brand} · `}
              {code}
            </button>
          ))}
        </aside>
      </fieldset>
      <footer>
        Camera images stay on this device. Product lookups send barcode numbers
        to <a href="https://world.openfoodfacts.org/">Open Food Facts</a> and,
        when needed and configured, USDA. Generic food data from{" "}
        <a href="https://fdc.nal.usda.gov/">USDA FoodData Central</a> (public
        domain).
      </footer>
    </>
  );
}
