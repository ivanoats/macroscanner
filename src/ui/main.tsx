import { Ledger } from "./Ledger.tsx";
import { createRoot } from "react-dom/client";
import { useRef, useState, useEffect } from "react";
import { barcode, type Barcode } from "../domain/barcode.ts";
import type { Result } from "../adapters/off.ts";
import "./style.css";

function App() {
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef<AbortController | null>(null);
  const [raw, setRaw] = useState("");
  const [eight, setEight] = useState("");
  const [active, setActive] = useState(false);
  const [message, setMessage] = useState("");
  const [product, setProduct] =
    useState<Extract<Result, { status: "found" }>>();
  const length = raw.replace(/[ -]/g, "").length;
  function cancel() {
    session.current?.abort();
    setActive(false);
    setMessage("");
  }
  useEffect(() => {
    function hide() {
      if (document.hidden) cancel();
    }
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", cancel);
    return () => {
      session.current?.abort();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", cancel);
    };
  }, []);
  async function lookup(code: Barcode | null) {
    cancel();
    setProduct(undefined);
    if (!code)
      return setMessage("Check the barcode length, format and check digit.");
    setRaw(code.raw);
    setEight(code.format);
    setMessage("Looking up " + code.raw + "…");
    const controller = (session.current = new AbortController());
    try {
      const response = await fetch("/api/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-MacroScan": "1" },
        body: JSON.stringify({ raw: code.raw, format: code.format }),
        signal: controller.signal,
      });
      const result: Result | null = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (
        !result ||
        !response.ok ||
        !["found", "incomplete", "not_found", "unavailable"].includes(
          result.status,
        )
      )
        return setMessage(
          "Lookup unavailable. Check the barcode and try again.",
        );
      if (result.status === "found") {
        setProduct(result);
        setMessage("");
      } else
        setMessage(
          {
            incomplete: "The product record is incomplete.",
            not_found: "No matching product found.",
            unavailable: "Lookup unavailable. Try again.",
          }[result.status],
        );
    } catch {
      if (!controller.signal.aborted)
        setMessage("Cannot reach the lookup service. Try again.");
    }
  }
  async function start() {
    cancel();
    setProduct(undefined);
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
        <strong>MacroScan</strong>
        <small>Food ledger</small>
      </header>
      <h1>Food log</h1>
      <Ledger productName={product?.name} />
      <h2>Find a product</h2>
      <p>Scan the barcode on a package or enter its digits.</p>
      <section>
        <div className="view">
          <video ref={video} playsInline muted hidden={!active} />
          {!active && <div className="bars" aria-hidden="true" />}
        </div>
        <button onClick={active ? cancel : start}>
          {active ? "Cancel scan" : "Scan barcode"}
        </button>
      </section>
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
            id="code"
            inputMode="numeric"
            autoComplete="off"
            value={raw}
            placeholder="8, 12 or 13 digits"
            required
            onChange={(e) => {
              cancel();
              setProduct(undefined);
              setRaw(e.target.value);
              setEight("");
            }}
          />
          <button>Look up</button>
        </div>
        {length === 8 && (
          <select
            aria-label="Barcode format"
            required
            value={eight}
            onChange={(e) => {
              cancel();
              setEight(e.target.value);
              setProduct(undefined);
            }}
          >
            <option value="">Choose format</option>
            <option value="EAN_8">EAN-8</option>
            <option value="UPC_E">UPC-E</option>
          </select>
        )}
      </form>
      <div role="status">
        {message}
        {product && (
          <article>
            <small>Open Food Facts · Unverified</small>
            <h2>{product.name}</h2>
            {product.brand} · {product.code}
          </article>
        )}
      </div>
      <footer>
        Camera images stay on this device. Product lookups send barcode numbers
        to <a href="https://world.openfoodfacts.org/">Open Food Facts</a>.
      </footer>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
