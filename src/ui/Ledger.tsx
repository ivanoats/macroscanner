import { rememberProduct } from "../storage/productCache.ts";
import {
  snapshot,
  enqueue,
  transition,
  listJobs,
  withPending,
  view,
  storeView,
  type Job,
} from "../storage/offline.ts";
import { Outbox, replay } from "./Outbox.tsx";
import { ledgerFetch, canSync, historyNamespace } from "./ledgerFetch.ts";
import { button, card, fieldInput } from "../../styled-system/recipes";
import { useState, useEffect, useRef } from "react";
import {
  sourceName,
  labelSchema,
  resolveServing,
  summary,
  portionText,
  type ExportKind,
  type Day,
  type Edit,
  type Entry,
} from "../domain/ledger.ts";

import { sendEntry, type EntryMutation } from "./entryRequest.ts";
import { EntryEditor } from "./EntryEditor.tsx";
import {
  readHistory,
  prepare,
  copyText,
  confirmCopy,
  type CopyText,
} from "./exportDay.ts";
import { DailyTotals } from "./DailyTotals.tsx";
import { Recents } from "./Recents.tsx";
import type { Product } from "../adapters/off.ts";
function today() {
  const now = new Date();
  return new Date(now.valueOf() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}
async function getDay(date: string) {
  const res = await ledgerFetch(
    { day: date },
    {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!res.ok) throw Error();
  const fresh = (await res.json()) as Day;
  await storeView(date, fresh);
  return fresh;
}
const blank = {
  name: "",
  amount: "",
  unit: "g",
  kcal: "",
  protein: "",
  carbs: "",
  fat: "",
  quantity: "1",
  portion: "serving",
  confirmed: false,
};
const fields = {
  amount: "Serving size",
  kcal: "Calories (kcal)",
  protein: "Protein (g)",
  carbs: "Carbs (g)",
  fat: "Fat (g)",
  quantity: "Quantity",
};
function fromProduct(product: Product) {
  const n = product.nutrition;
  const measured = n.reference === "per100" && n.unit;
  return {
    ...blank,
    name: product.name,
    confirmed: product.cache?.confirmed ?? false,
    unit: n.unit ?? "",
    amount: String(n.amount ?? ""),
    kcal: String(n.values.kcal ?? ""),
    protein: String(n.values.protein ?? ""),
    carbs: String(n.values.carbs ?? ""),
    fat: String(n.values.fat ?? ""),
    quantity: measured ? String(n.suggestedAmount ?? 100) : "1",
    portion: measured || "serving",
  };
}
function ReplaceLabel({
  product,
  replace,
}: {
  product: Product;
  replace: (product: Product) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming)
    return (
      <button
        type="button"
        className={button({ variant: "secondary" })}
        onClick={() => setConfirming(true)}
      >
        Replace form with {product.name}
      </button>
    );
  return (
    <div>
      <p>Discard your edits and use {product.name}?</p>
      <button
        type="button"
        className={button()}
        onClick={() => setConfirming(false)}
      >
        Keep edits
      </button>
      <button
        type="button"
        className={button({ variant: "secondary" })}
        onClick={() => replace(product)}
      >
        Discard edits
      </button>
    </div>
  );
}
type EditResult =
  | { kind: "save" | "undo"; receipt: Entry }
  | { kind: "conflict"; current: Entry | null };

function conflictNotice(current: Entry | null, date: string) {
  return current
    ? `Undo skipped. This entry changed on another device. The entry is now on ${date}.`
    : "Undo skipped. This entry was removed.";
}
function editNotice(result: EditResult, day: Day) {
  if (result.kind === "conflict") {
    const reported = result.current;
    if (reported && !day.entries.some((item) => item.id === reported.id))
      return "Undo skipped. The entry moved again or was removed before this day loaded.";
    return conflictNotice(reported, day.date);
  }
  const current = day.entries.find((item) => item.id === result.receipt.id);
  if (!current)
    return "This entry was moved or removed after the change. Check Recents for its latest portion.";
  if (current.revision !== result.receipt.revision)
    return "This entry changed again. Showing the latest saved version.";
  return result.kind === "save" ? "Edit saved." : "Edit undone.";
}

export function Ledger({
  product,
  onProductSaved,
}: {
  product?: Product | null;
  onProductSaved?: (previous: Product, saved: Product) => void;
}) {
  const [date, setDate] = useState(today);
  const [day, setDay] = useState<Day>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [offline, setOffline] = useState(navigator.onLine === false);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const partial =
    offline ||
    Boolean(cachedAt) ||
    jobs.some((j) => j.scope === historyNamespace() && j.entry.date === date);
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<EntryMutation | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState("");
  const [fallback, setFallback] = useState<CopyText | null>(null);
  const [offlineCopy, setOfflineCopy] = useState(false);
  const sequence = useRef(0);
  const saving = useRef(false);
  const [portionGrams, setPortionGrams] = useState<number | null>(null);
  const [imported, setImported] = useState<Product | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [undoEdit, setUndoEdit] = useState<Edit | null>(null);
  const dateControl = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const completion = useRef<{ date: string; result: EditResult } | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [editingTargets, setEditingTargets] = useState(false);
  const locked =
    editingTargets || busy || Boolean(pending) || Boolean(editId) || finishing;

  useEffect(() => {
    if (restoreFocus.current && !locked && (day?.date === date || error)) {
      restoreFocus.current = false;
      dateControl.current?.focus();
    }
  }, [locked, day, date, error]);

  async function finishEdit(destination?: string, result?: EditResult) {
    restoreFocus.current = true;
    setEditId(null);
    if (!destination) return;
    completion.current = result ? { date: destination, result } : null;
    setFinishing(true);
    if (destination !== date) setDate(destination);
    else await refresh(destination);
  }

  async function finishUndo(response: Response) {
    const result = await response.json();
    setPending(null);
    setUndoEdit(null);
    if (response.status === 409) {
      const current: Entry | null = result.current ?? null;
      await finishEdit(current?.date ?? date, { kind: "conflict", current });
    } else {
      await finishEdit(result.date, { kind: "undo", receipt: result });
    }
  }
  const initial = useRef(blank);
  const foodName = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  function clearImport() {
    setImported(null);
    initial.current = blank;
  }
  function loadProduct(match: Product) {
    const draft = fromProduct(match);
    initial.current = draft;
    setForm(draft);
    setPortionGrams(null);
    setImported(match);
    setEditing(true);
    requestAnimationFrame(() => {
      foodName.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: "start" });
    });
  }
  const handledProduct = useRef<Product | null>(null);
  useEffect(() => {
    if (locked || !product?.nutrition || handledProduct.current === product)
      return;
    handledProduct.current = product;
    if (!editing || form === initial.current) loadProduct(product);
  }, [product, locked, editing, form]);
  function describeLabel() {
    const baseGrams = imported?.portions
      ? (portionGrams ?? 100)
      : (imported?.nutrition.suggestedAmount ?? 100);
    const referenceAmount =
      imported?.nutrition.reference === "per100" &&
      form.unit === initial.current.unit &&
      (form.amount === initial.current.amount || portionGrams !== null)
        ? baseGrams
        : undefined;
    const usda = imported?.code.startsWith("fdc:");
    const generic = usda && !imported?.gtin14;
    const provider =
      imported?.cache?.manual || imported?.manualBarcode
        ? "Manual label"
        : usda
          ? "USDA FoodData Central"
          : "Open Food Facts";
    const corrected =
      imported &&
      (
        ["name", "amount", "unit", "kcal", "protein", "carbs", "fat"] as const
      ).some((k) => form[k] !== initial.current[k]);
    return { generic, provider, referenceAmount, corrected };
  }
  const { generic, provider, referenceAmount, corrected } = describeLabel();
  const label = labelSchema.safeParse({
    ...form,
    ...Object.fromEntries(
      Object.keys(fields).map((k) => {
        const value = form[k as keyof typeof fields];
        return [k, value === "" ? undefined : Number(value)];
      }),
    ),
  });
  const preview = label.success ? resolveServing(label.data) : null;

  function refreshFailed(date: string) {
    const result = completion.current?.result;
    setFinishing(false);
    if (result?.kind === "conflict") {
      setNotice(
        result.current
          ? `Undo skipped. The last reported date was ${date}. Refresh to check the entry.`
          : "Undo skipped. This entry was removed.",
      );
    } else if (result) {
      setNotice("Change received. Refresh to check the latest version.");
    }
    setError("Could not load this day.");
  }

  async function refresh(date: string) {
    if (completion.current?.date !== date) completion.current = null;
    const n = ++sequence.current;
    setDay(undefined);
    setError("");
    setCopy("");
    setFallback(null);
    setOfflineCopy(false);
    try {
      const fresh = await getDay(date);
      if (n === sequence.current) {
        if (completion.current) {
          setNotice(editNotice(completion.current.result, fresh));
          completion.current = null;
        }
        setFinishing(false);
        setCachedAt(null);
        setDay(fresh);
        return fresh;
      }
    } catch {
      const cached = await view<Day>(date);
      if (n === sequence.current) {
        refreshFailed(date);
        setCachedAt(cached?.at ?? -1);
        if (cached) {
          setDay(cached.value);
          setError("");
        }
      }
    }
    return null;
  }
  useEffect(() => {
    setNotice("");
    void refresh(date);
  }, [date]);

  async function reload() {
    setJobs(await listJobs());
  }
  const syncRef = useRef(sync);
  async function sync(manual = false) {
    if (saving.current || locked) return;
    saving.current = true;
    try {
      const queued = await listJobs();
      setJobs(queued);
      if (!queued.length && !manual && !cachedAt) return;
      setBusy(true);
      if (navigator.onLine === false) {
        if (manual) setError("Still offline. Reconnect to sync.");
        return;
      }
      if (!canSync()) await getDay(date);
      const changed = await replay();
      await reload();
      if (changed || manual || cachedAt || queued.length) {
        setNotice("");
        await refresh(date);
      }
    } catch {
      if (manual) setError("Cannot sync yet. Reconnect and retry.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  syncRef.current = sync;
  useEffect(() => {
    function connectivity() {
      setOffline(navigator.onLine === false);
      if (navigator.onLine !== false) syncRef.current();
    }
    window.addEventListener("offline", connectivity);
    const resume = () => {
      if (!document.hidden) syncRef.current();
    };
    if (typeof indexedDB !== "undefined") syncRef.current();
    window.addEventListener("online", connectivity);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("online", connectivity);
      window.removeEventListener("offline", connectivity);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  function repeat(entry: Entry) {
    return submit(
      {
        id: crypto.randomUUID(),
        key: crypto.randomUUID(),
        expectedRevision: 0,
        date,
        capturedAt: new Date().toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        repeatOf: entry.id,
        sourceRevision: entry.revision,
      },
      entry,
    );
  }
  async function save() {
    if (!label.success) return;
    await submit(
      pending ?? {
        id: crypto.randomUUID(),
        key: crypto.randomUUID(),
        expectedRevision: 0 as const,
        date,
        capturedAt: new Date().toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        label: label.data,
        ...(imported
          ? {
              catalog: {
                code: imported.code,
                gtin14: imported.gtin14,
                capturedAt: imported.capturedAt,
                corrected: Boolean(
                  corrected || imported.cache?.manual || imported.manualBarcode,
                ),
                revision: imported.cache?.revision ?? imported.proposedFor,
                manualBarcode: imported.manualBarcode,
                reference:
                  label.data.amount === 100
                    ? imported.nutrition.reference
                    : "serving",
              },
            }
          : {}),
      },
    );
  }
  async function rejectWrite(write: EntryMutation, status: number) {
    setPending(null);
    if (!("label" in write)) {
      await refresh(date);
      setError(
        "This entry changed or is unavailable. Check the refreshed day before trying again.",
      );
      return;
    }
    setError(
      status === 409
        ? "Entry conflict. Check the day before logging again."
        : "Check the label and date.",
    );
  }
  async function stageAddition(write: EntryMutation, source?: Entry) {
    if (("repeatOf" in write || "label" in write) && !pending) {
      const eligible =
        "repeatOf" in write ||
        !write.catalog ||
        (imported?.cache &&
          !corrected &&
          imported.cache.confirmed === write.label.confirmed);
      if (eligible && typeof indexedDB !== "undefined") {
        try {
          await enqueue(snapshot(write, source));
          return true;
        } catch {
          if (navigator.onLine === false || !canSync()) {
            setPending(null);
            setError("Device storage unavailable. Reconnect to save.");
            return null;
          }
        }
      } else if (navigator.onLine === false || !canSync()) {
        setPending(null);
        setError("Reconnect to save product changes.");
        return null;
      }
    }
    return false;
  }
  async function updateSavedLabel(write: EntryMutation, response: Response) {
    if ("label" in write && write.catalog?.revision !== undefined) {
      const result = await response.json().catch(() => null);
      if (result?.product) {
        await rememberProduct(result.product).catch(() =>
          console.warn("Label cache unavailable"),
        );
        if (onProductSaved && imported && product === imported) {
          // Keep the saved revision for reuse without reopening the form.
          handledProduct.current = result.product;
          onProductSaved(imported, result.product);
        }
      }
    }
  }
  async function finishResponse(write: EntryMutation, response: Response) {
    if ("quantity" in write && (response.ok || response.status === 409)) {
      await finishUndo(response);
      return;
    }
    if (
      response.status === 409 &&
      "label" in write &&
      (
        await response
          .clone()
          .json()
          .catch(() => null)
      )?.status === "product_conflict"
    ) {
      setPending(null);
      setError(
        "This product changed on another device. Look it up again and review the saved label before logging.",
      );
      return;
    }
    if ([400, 404, 409, 422].includes(response.status)) {
      await rejectWrite(write, response.status);
      return;
    }
    if (!response.ok) throw Error();
    await updateSavedLabel(write, response);
    setPending(null);
    setEditing(false);
    setForm(blank);
    clearImport();
    const fresh = await refresh(date);
    if (!fresh) return;
    if (!("date" in write)) {
      setNotice("Repeat undone.");
    } else if (!fresh.entries.some((entry) => entry.id === write.id)) {
      setNotice("This entry was saved and later removed.");
    } else if ("repeatOf" in write) {
      setNotice("Portion logged.");
    }
  }
  async function submit(write: EntryMutation, source?: Entry) {
    if (saving.current) return;
    saving.current = true;
    completion.current = null;
    setBusy(true);
    setNotice("");
    setCopy("");
    setFallback(null);
    setOfflineCopy(false);
    setPending(write);
    setError("");
    let staged = false;
    try {
      const queued = await stageAddition(write, source);
      if (queued === null) return;
      staged = queued;
      if (staged && (navigator.onLine === false || !canSync()))
        throw new Error("Waiting for connection");
      if (staged && !(await transition(write.key, "send"))) {
        setPending(null);
        await reload();
        return;
      }
      const response = await sendEntry(write);
      if (staged) {
        if (response.ok) {
          if ((await response.clone().json()).id !== write.id) throw Error();
          await transition(write.key, "ack");
        } else if ([400, 404, 409, 422].includes(response.status)) {
          await transition(write.key, "reject");
          await reload();
          setPending(null);
          setEditing(false);
          setForm(blank);
          clearImport();
          return;
        } else throw Error();
        staged = false;
      }
      await finishResponse(write, response);
    } catch {
      if (staged) {
        setPending(null);
        setEditing(false);
        setForm(blank);
        clearImport();
        try {
          await reload();
          setNotice("Saved on this device. Reconnect to sync.");
        } catch {
          setError(
            "Cannot read pending entries. Check this device before logging again.",
          );
        }
        return;
      }
      setError(
        write.expectedRevision > 0
          ? "Undo not confirmed. Retry to check the result."
          : "Save not confirmed. Retry this same entry to avoid duplicates.",
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  async function exportLog(day: Day, kind: ExportKind, entry?: Entry) {
    setBusy(true);
    setFallback(null);
    setCopy("");
    try {
      const result = await copyText(prepareCopy(day, kind, entry));
      if (typeof result === "string") setCopy(result);
      else setFallback(result);
    } finally {
      setBusy(false);
    }
  }
  async function prepareCopy(day: Day, kind: ExportKind, entry?: Entry) {
    if (entry)
      return prepare(
        { ...day, entries: [entry], totals: entry.nutrients },
        "item",
      );
    if (kind === "partial") return prepare(day, kind);
    try {
      const before = readHistory(day.date);
      const fresh = await getDay(day.date);
      setCachedAt(null);
      setDay(fresh);
      setOfflineCopy(false);
      return prepare(fresh, kind, before);
    } catch {
      setOfflineCopy(true);
      return "Could not refresh this day. A partial copy includes only the entries shown.";
    }
  }
  function renderExport(day: Day) {
    return (
      <>
        <div className="entry-actions">
          <button
            type="button"
            className={button({ variant: "secondary" })}
            disabled={locked || partial}
            onClick={() => exportLog(day, "day")}
          >
            Copy day
          </button>
          <button
            type="button"
            className={button({ variant: "secondary" })}
            disabled={locked || partial}
            onClick={() => exportLog(day, "additions")}
          >
            Copy new entries
          </button>
          {(offlineCopy || pending || partial) && (
            <button
              type="button"
              className={button({ variant: "secondary" })}
              disabled={busy || Boolean(editId) || editingTargets}
              onClick={() => exportLog(day, "partial")}
            >
              Copy partial day
            </button>
          )}
        </div>
        {copy && (
          <p>
            <output>{copy}</output>
          </p>
        )}
        {(copy || fallback) && (
          <small>
            Copy history stays in this browser. MacroScan can’t tell whether you
            pasted the text.
          </small>
        )}
        {fallback && (
          <>
            <label>
              Copy this text
              <textarea
                className={fieldInput()}
                readOnly
                onFocus={(e) => e.target.select()}
                value={fallback.text}
              />
            </label>
            <button
              type="button"
              className={button()}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setCopy(await confirmCopy(fallback));
                setBusy(false);
                setFallback(null);
              }}
            >
              I copied it
            </button>
          </>
        )}
      </>
    );
  }
  function renderServingUnit() {
    return (
      <label>
        Serving unit
        <select
          className={fieldInput()}
          value={form.unit}
          onChange={(e) =>
            setForm({
              ...form,
              unit: e.target.value,
              quantity: "1",
              portion: "serving",
              confirmed: false,
            })
          }
        >
          {!form.unit && <option value="">Choose unit</option>}
          <option value="g">g</option>
          <option value="ml">mL</option>
        </select>
      </label>
    );
  }
  function renderPortionUnit() {
    return (
      <label>
        Portion unit
        <select
          className={fieldInput()}
          value={form.portion}
          onChange={(e) => setForm({ ...form, portion: e.target.value })}
        >
          <option value="serving">
            {imported?.nutrition.reference === "per100"
              ? "Reference portions"
              : "Servings"}
          </option>
          {form.unit === "g" ? (
            ["g", "oz"].map((unit) => <option key={unit}>{unit}</option>)
          ) : (
            <option value="ml">mL</option>
          )}
        </select>
      </label>
    );
  }
  function renderLabel() {
    return (
      <fieldset disabled={locked}>
        <legend>Nutrition label</legend>
        <label>
          Food name
          <input
            ref={foodName}
            className={fieldInput()}
            required
            maxLength={180}
            value={form.name}
            onChange={(e) =>
              setForm({ ...form, name: e.target.value, confirmed: false })
            }
          />
        </label>
        {product && product !== imported && (
          <ReplaceLabel
            key={product.capturedAt}
            product={product}
            replace={loadProduct}
          />
        )}
        {imported && (
          <p>
            {imported.proposedFor !== undefined &&
              !imported.manualBarcode &&
              imported.proposedFor > 0 &&
              "Logging this label replaces the saved product. "}
            {corrected ? "Manual correction" : provider} · {imported.code}
            {imported.nutrition.label && (
              <> · Package serving {imported.nutrition.label}</>
            )}
            {imported.nutrition.conflict && (
              <> · Conflicting measurements. Check the package.</>
            )}
            {!form.unit && <> Choose grams or milliliters before logging.</>}
          </p>
        )}
        <div className="pair">
          {numberField("amount")}
          {renderServingUnit()}
        </div>
        <p>
          {imported?.nutrition.reference === "per100" && form.amount === "100"
            ? form.unit
              ? `Catalog values per 100 ${form.unit === "ml" ? "mL" : "g"}. `
              : "Confirm whether the values are per 100 g or 100 mL. "
            : "Enter values for one label serving. "}
          {generic
            ? "Check the preparation and fill in any blanks."
            : imported && "Check the label and fill in any blanks."}
        </p>
        <div className="pair">
          {numberField("kcal")}
          {numberField("protein")}
          {numberField("carbs")}
          {numberField("fat")}
        </div>
        {!generic && (
          <label>
            <input
              type="checkbox"
              checked={form.confirmed}
              onChange={(e) =>
                setForm({ ...form, confirmed: e.target.checked })
              }
            />{" "}
            I checked the package label
          </label>
        )}
        {renderPortion()}
      </fieldset>
    );
  }
  function renderPortion() {
    return (
      <>
        <h2>My portion</h2>
        {form.unit === "g" && imported?.portions?.length ? (
          <div className="entry-actions">
            {imported.portions.map(({ label, grams }) => (
              <button
                type="button"
                className={button({ variant: "secondary" })}
                key={`${label}-${grams}`}
                onClick={() => {
                  setPortionGrams(grams);
                  setForm({ ...form, quantity: String(grams), portion: "g" });
                }}
              >
                {label} · {grams} g
              </button>
            ))}
          </div>
        ) : null}
        <div className="pair">
          {numberField("quantity")}
          {renderPortionUnit()}
        </div>
        {referenceAmount && form.unit && (
          <small>
            1× = {referenceAmount} {form.unit === "ml" ? "mL" : "g"}
          </small>
        )}
        <div className="multipliers">
          {[0.5, 1, 1.5, 2].map((x) => (
            <button
              className={button({ variant: "secondary" })}
              type="button"
              key={x}
              onClick={() =>
                setForm({
                  ...form,
                  quantity: referenceAmount
                    ? String(x * referenceAmount)
                    : String(x),
                  portion: referenceAmount ? form.unit : "serving",
                })
              }
            >
              {x}×
            </button>
          ))}
        </div>
      </>
    );
  }
  function renderDay(day: Day) {
    return (
      <section className={card()}>
        <strong>{partial ? "Partial daily totals" : "Daily totals"}</strong>
        {cachedAt && cachedAt > 0 && (
          <small>
            Cached day · last refreshed {new Date(cachedAt).toLocaleString()}
          </small>
        )}
        <DailyTotals
          totals={day.totals}
          editing={editingTargets}
          onEditing={setEditingTargets}
          disabled={locked || editing || offline || Boolean(cachedAt)}
        />
        {renderExport(day)}
        {day.entries.map((entry) => (
          <div className="entry" key={entry.id}>
            <b>{entry.snapshot.name}</b> · {portionText(entry)}
            <br />
            <small>
              {summary(entry.nutrients)}
              <br />
              {sourceName(entry)} ·{" "}
              {entry.snapshot.provenance.verification === "label_confirmed"
                ? "Label confirmed"
                : "Unverified"}
            </small>
            {editId === entry.id ? (
              <EntryEditor
                entry={entry}
                onClose={finishEdit}
                onSaved={(saved) => {
                  setUndoEdit({
                    id: entry.id,
                    key: crypto.randomUUID(),
                    expectedRevision: saved.revision,
                    date: entry.date,
                    quantity: entry.portion.quantity,
                    portion: entry.portion.unit,
                  });
                  return finishEdit(saved.date, {
                    kind: "save",
                    receipt: saved,
                  });
                }}
              />
            ) : (
              !editing &&
              !editId &&
              !offline &&
              !cachedAt &&
              !jobs.some((j) => j.entry.id === entry.id) && (
                <div className="entry-actions">
                  <button
                    type="button"
                    className={button({ variant: "secondary" })}
                    disabled={locked}
                    aria-label={`Edit ${entry.snapshot.name}, ${portionText(entry)}`}
                    onClick={() => {
                      setError("");
                      setCopy("");
                      setFallback(null);
                      setOfflineCopy(false);
                      setNotice("");
                      setEditId(entry.id);
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={button({ variant: "secondary" })}
                    disabled={locked}
                    aria-label={`Copy item ${entry.snapshot.name}, ${portionText(entry)}`}
                    onClick={() => exportLog(day, "item", entry)}
                  >
                    Copy item
                  </button>
                  {undoEdit?.id === entry.id &&
                    undoEdit.expectedRevision === entry.revision && (
                      <button
                        type="button"
                        className={button({ variant: "secondary" })}
                        disabled={locked}
                        onClick={() => submit(undoEdit)}
                      >
                        Undo edit
                      </button>
                    )}
                  {entry.repeatOf && (
                    <button
                      type="button"
                      className={button({ variant: "secondary" })}
                      disabled={locked}
                      aria-label={`Undo repeat ${entry.snapshot.name}, ${portionText(entry)}`}
                      onClick={() =>
                        submit({
                          id: entry.id,
                          key: crypto.randomUUID(),
                          expectedRevision: entry.revision,
                        })
                      }
                    >
                      Undo repeat
                    </button>
                  )}
                </div>
              )
            )}
          </div>
        ))}
        {!day.entries.length && <small>No food logged yet.</small>}
      </section>
    );
  }
  function numberField(key: keyof typeof fields) {
    return (
      <label>
        {fields[key]}
        <input
          className={fieldInput()}
          required
          type="number"
          step="any"
          min="0"
          inputMode="decimal"
          value={form[key]}
          onChange={(e) =>
            setForm({
              ...form,
              [key]: e.target.value,
              confirmed: key === "quantity" && form.confirmed,
            })
          }
        />
      </label>
    );
  }
  function renderStatus() {
    return (
      <>
        {" "}
        {error && (
          <p role="alert">
            {error}{" "}
            {!pending && (editing || editId) && (
              <button className={button()} onClick={() => refresh(date)}>
                Refresh
              </button>
            )}
          </p>
        )}
        {pending && (
          <output>
            One pending change on this device. Backups include only saved
            changes.
          </output>
        )}
        {pending && !editing && !busy && (
          <button
            type="button"
            className={button()}
            onClick={() => submit(pending)}
          >
            {pending.expectedRevision > 0 ? "Retry undo" : "Retry save"}
          </button>
        )}
        <span aria-live="polite" aria-atomic="true">
          {notice}
        </span>
      </>
    );
  }
  function renderLogForm() {
    return (
      <form
        ref={panel}
        className={card()}
        onSubmit={(e) => {
          e.preventDefault();
          return save();
        }}
      >
        {renderLabel()}
        <p aria-live="polite">
          {preview
            ? `${portionText(preview)} · ${summary(preview.nutrients)}`
            : "Enter all values and a positive serving size and quantity."}
        </p>
        <div className="row">
          <button className={button()} disabled={!preview || busy}>
            {pending ? "Retry save" : "Log item"}
          </button>
          <button
            className={button({ variant: "secondary" })}
            type="button"
            disabled={locked}
            onClick={() => {
              setEditing(false);
              setForm(blank);
              clearImport();
            }}
          >
            Cancel
          </button>
        </div>
      </form>
    );
  }
  return (
    <>
      <div className="row date">
        <input
          className={fieldInput()}
          ref={dateControl}
          aria-label="Ledger date"
          type="date"
          disabled={locked}
          value={date}
          onChange={(e) => {
            if (e.target.value) setDate(e.target.value);
          }}
        />
        <button
          className={button()}
          disabled={locked}
          onClick={() =>
            date === today() ? void refresh(date) : setDate(today())
          }
        >
          Today
        </button>
      </div>
      {renderStatus()}
      <Outbox
        jobs={jobs}
        disabled={locked}
        retry={() => sync(true)}
        reload={reload}
      />
      {cachedAt === -1 && !day && <p>Day unavailable. Totals unknown.</p>}
      {day?.date === date && renderDay(withPending(day, jobs))}
      {!editId && !editing && (
        <>
          <div className="row actions">
            <button
              className={button()}
              disabled={locked}
              onClick={() => setEditing(true)}
            >
              Manual food
            </button>
            <button
              className={button({ variant: "secondary" })}
              disabled={locked}
              onClick={() => refresh(date)}
            >
              Refresh
            </button>
          </div>
          {(day?.date === date || cachedAt === -1) && (
            <Recents
              day={
                day ?? {
                  date,
                  entries: [],
                  revision: 0,
                  totals: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
                }
              }
              disabled={locked}
              repeat={repeat}
            />
          )}
        </>
      )}
      {editing && renderLogForm()}
    </>
  );
}
