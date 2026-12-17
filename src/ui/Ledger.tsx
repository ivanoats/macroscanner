import { button, card, fieldInput } from "../../styled-system/recipes";
import { useState, useEffect, useRef } from "react";
import {
  macros,
  labelSchema,
  resolveServing,
  summary,
  portionText,
  markdown,
  type Day,
  type Write,
} from "../domain/ledger.ts";

function today() {
  const now = new Date();
  return new Date(now.valueOf() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}
async function getDay(date: string) {
  const res = await fetch("/api/days/" + date, { cache: "no-store" });
  if (!res.ok) throw Error();
  return (await res.json()) as Day;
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
export function Ledger({ productName }: { productName?: string }) {
  const [date, setDate] = useState(today);
  const [day, setDay] = useState<Day>();
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Write>();
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState("");
  const [fallback, setFallback] = useState("");
  const sequence = useRef(0);
  const saving = useRef(false);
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

  async function refresh(date: string) {
    const n = ++sequence.current;
    setDay(undefined);
    setError("");
    setCopy("");
    setFallback("");
    try {
      const fresh = await getDay(date);
      if (n === sequence.current) setDay(fresh);
    } catch {
      if (n === sequence.current) setError("Could not load this day.");
    }
  }
  useEffect(() => {
    void refresh(date);
  }, [date]);

  async function save() {
    if (!label.success || saving.current) return;
    saving.current = true;
    const write = pending ?? {
      id: crypto.randomUUID(),
      key: crypto.randomUUID(),
      expectedRevision: 0 as const,
      date,
      capturedAt: new Date().toISOString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      label: label.data,
    };
    setBusy(true);
    setPending(write);
    setError("");
    try {
      const response = await fetch("/api/entries/" + write.id, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-MacroScan": "1" },
        body: JSON.stringify(write),
      });
      if (response.status === 400 || response.status === 409) {
        setPending(undefined);
        setError(
          response.status === 409
            ? "Entry conflict. Check the day before logging again."
            : "Check the label and date.",
        );
        return;
      }
      if (!response.ok) throw Error();
      setPending(undefined);
      setEditing(false);
      setForm(blank);
      await refresh(date);
    } catch {
      setError(
        "Save not confirmed. Retry this same entry to avoid duplicates.",
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  async function copyDay() {
    setBusy(true);
    setFallback("");
    setCopy("");
    try {
      const fresh = getDay(date).then((data) => {
        setDay(data);
        return markdown(data);
      });
      // Safari needs clipboard.write during the tap, before the fresh read finishes.
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": fresh
              .then((text) => new Blob([text], { type: "text/plain" }))
              .catch(() => Promise.reject(new Error("Day unavailable"))),
          }),
        ]);
        setCopy("Day copied");
      } catch {
        setFallback(await fresh);
      }
    } catch {
      setCopy("Could not refresh this day. Try again.");
    } finally {
      setBusy(false);
    }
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
  return (
    <>
      <div className="row date">
        <input
          className={fieldInput()}
          aria-label="Ledger date"
          type="date"
          disabled={busy || !!pending}
          value={date}
          onChange={(e) => {
            if (e.target.value) setDate(e.target.value);
          }}
        />
        <button
          className={button()}
          disabled={busy || !!pending}
          onClick={() =>
            date === today() ? void refresh(date) : setDate(today())
          }
        >
          Today
        </button>
      </div>
      {error && (
        <p role="alert">
          {error}{" "}
          {!pending && (
            <button className={button()} onClick={() => refresh(date)}>
              Refresh
            </button>
          )}
        </p>
      )}
      {day?.date === date && (
        <section className={card()}>
          <div className="row">
            <strong>Daily totals</strong>
            <button
              className={button({ variant: "secondary" })}
              disabled={busy || !!pending}
              onClick={copyDay}
            >
              Copy day
            </button>
          </div>
          <dl>
            {macros(day.totals).map((value, i) => (
              <div key={i}>
                <dt>{["Energy", "Protein", "Carbs", "Fat"][i]}</dt>
                <dd>
                  {value} <small>{i === 0 ? "kcal" : "g"}</small>
                </dd>
              </div>
            ))}
          </dl>
          {copy && <small>{copy}</small>}
          {fallback && (
            <label>
              Copy this text
              <textarea
                className={fieldInput()}
                readOnly
                onFocus={(e) => e.target.select()}
                value={fallback}
              />
            </label>
          )}
          {day.entries.map((entry) => (
            <div className="entry" key={entry.id}>
              <b>{entry.snapshot.name}</b> · {portionText(entry)}
              <br />
              <small>
                {summary(entry.nutrients)}
                <br />
                Manual ·{" "}
                {entry.snapshot.provenance.verification === "label_confirmed"
                  ? "Label confirmed"
                  : "Unverified"}
              </small>
            </div>
          ))}
          {!day.entries.length && <small>No food logged yet.</small>}
        </section>
      )}
      {!editing ? (
        <div className="row actions">
          <button
            className={button()}
            disabled={busy}
            onClick={() => setEditing(true)}
          >
            Manual food
          </button>
          <button
            className={button({ variant: "secondary" })}
            disabled={busy}
            onClick={() => refresh(date)}
          >
            Refresh
          </button>
        </div>
      ) : (
        <form
          className={card()}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy || !!pending}>
            <legend>Nutrition label</legend>
            <label>
              Food name
              <input
                className={fieldInput()}
                required
                maxLength={180}
                value={form.name}
                onChange={(e) =>
                  setForm({ ...form, name: e.target.value, confirmed: false })
                }
              />
            </label>
            {productName && (
              <button
                type="button"
                className={button({ variant: "secondary" })}
                onClick={() =>
                  setForm({ ...form, name: productName, confirmed: false })
                }
              >
                Use {productName}
              </button>
            )}
            <div className="pair">
              {numberField("amount")}
              <label>
                Serving unit
                <select
                  className={fieldInput()}
                  value={form.unit}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      unit: e.target.value,
                      portion: "serving",
                      confirmed: false,
                    })
                  }
                >
                  <option value="g">g</option>
                  <option value="ml">mL</option>
                </select>
              </label>
            </div>
            <p>Enter values for one label serving.</p>
            <div className="pair">
              {numberField("kcal")}
              {numberField("protein")}
              {numberField("carbs")}
              {numberField("fat")}
            </div>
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
            <h2>My portion</h2>
            <div className="pair">
              {numberField("quantity")}
              <label>
                Portion unit
                <select
                  className={fieldInput()}
                  value={form.portion}
                  onChange={(e) =>
                    setForm({ ...form, portion: e.target.value })
                  }
                >
                  <option value="serving">Servings</option>
                  {form.unit === "g" ? (
                    <>
                      <option>g</option>
                      <option>oz</option>
                    </>
                  ) : (
                    <option value="ml">mL</option>
                  )}
                </select>
              </label>
            </div>
            <div className="multipliers">
              {[0.5, 1, 1.5, 2].map((x) => (
                <button
                  className={button({ variant: "secondary" })}
                  type="button"
                  key={x}
                  onClick={() =>
                    setForm({
                      ...form,
                      quantity: String(x),
                      portion: "serving",
                    })
                  }
                >
                  {x}×
                </button>
              ))}
            </div>
          </fieldset>
          <p aria-live="polite">
            {preview
              ? portionText(preview) + " · " + summary(preview.nutrients)
              : "Enter all values and a positive serving size and quantity."}
          </p>
          <div className="row">
            <button className={button()} disabled={!preview || busy}>
              {pending ? "Retry save" : "Log item"}
            </button>
            <button
              className={button({ variant: "secondary" })}
              type="button"
              disabled={busy || !!pending}
              onClick={() => {
                setEditing(false);
                setForm(blank);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </>
  );
}
