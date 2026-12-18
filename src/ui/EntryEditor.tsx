import { sendEntry } from "./entryRequest.ts";
import { useEffect, useRef, useState } from "react";
import { button, fieldInput } from "../../styled-system/recipes";
import {
  daySchema,
  reviseEntry,
  portionText,
  summary,
  type Entry,
  type Edit,
} from "../domain/ledger.ts";

type Props = Readonly<{
  entry: Entry;
  onClose: (date?: string) => void;
  onSaved: (updated: Entry) => void;
}>;

export function EntryEditor({ entry, onClose, onSaved }: Props) {
  const [date, setDate] = useState(entry.date);
  const [quantity, setQuantity] = useState(String(entry.portion.quantity));
  const [portion, setPortion] = useState(entry.portion.unit);
  const [pending, setPending] = useState<Edit | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const editor = useRef<HTMLFormElement>(null);
  useEffect(() => {
    editor.current?.focus({ preventScroll: true });
    editor.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Entry | null>();
  const draft = { date, quantity: Number(quantity), portion };
  const preview = daySchema.safeParse(date).success
    ? reviseEntry(entry, draft)
    : null;
  const basis = entry.snapshot.facts.original.basis;
  const changed =
    date !== entry.date ||
    draft.quantity !== entry.portion.quantity ||
    portion !== entry.portion.unit;

  async function save() {
    if (sending.current || !preview || !changed || conflict !== undefined)
      return;
    const write = pending ?? {
      ...draft,
      id: entry.id,
      expectedRevision: entry.revision,
      key: crypto.randomUUID(),
    };
    sending.current = true;
    setBusy(true);
    setPending(write);
    setError("");
    try {
      const response = await sendEntry(write);
      if (response.status === 409) {
        const result = await response.json();
        setConflict(result.current ?? null);
        setPending(null);
      } else if ([400, 404, 422].includes(response.status)) {
        setPending(null);
        setError("Check the portion and date before saving.");
      } else {
        if (!response.ok) throw new Error("Unconfirmed edit");
        onSaved(await response.json());
      }
    } catch {
      setError("Edit not confirmed. Retry to check the result.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function renderUnit() {
    return (
      <label>
        <span>Portion unit</span>
        <select
          className={fieldInput()}
          value={portion}
          onChange={(event) =>
            setPortion(event.target.value as Edit["portion"])
          }
        >
          <option value="serving">
            {entry.snapshot.provenance.reference === "per100"
              ? "Reference portions"
              : "Servings"}
          </option>
          {basis.unit === "g" ? (
            <>
              <option value="g">g</option>
              <option value="oz">oz</option>
            </>
          ) : (
            <option value="ml">mL</option>
          )}
        </select>
      </label>
    );
  }
  function renderFields() {
    return (
      <fieldset disabled={Boolean(pending) || conflict !== undefined}>
        <legend>Edit portion and date</legend>
        <label>
          <span>Entry date</span>
          <input
            className={fieldInput()}
            type="date"
            required
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
        <div className="pair">
          <label>
            <span>Quantity</span>
            <input
              className={fieldInput()}
              required
              type="number"
              step="any"
              inputMode="decimal"
              min="0.000001"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          </label>
          {renderUnit()}
        </div>
        <small>
          1× = {basis.amount} {basis.unit === "ml" ? "mL" : "g"} on the saved
          label
        </small>
        <div className="multipliers">
          {[0.5, 1, 1.5, 2].map((x) => (
            <button
              key={x}
              className={button({ variant: "secondary" })}
              type="button"
              onClick={() => {
                setQuantity(String(x));
                setPortion("serving");
              }}
            >
              {x}×
            </button>
          ))}
        </div>
      </fieldset>
    );
  }
  return (
    <form
      ref={editor}
      tabIndex={-1}
      aria-label={`Edit ${entry.snapshot.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        return save();
      }}
    >
      {renderFields()}
      <p aria-live="polite">
        {preview
          ? `Your edit · ${date} · ${portionText(preview)} · ${summary(preview.nutrients)}`
          : "Enter a valid date and a positive portion."}
      </p>
      {error && <p role="alert">{error}</p>}
      {conflict !== undefined ? (
        <>
          <p role="alert">
            {conflict
              ? `This entry changed. Saved now · ${conflict.date} · ${portionText(conflict)} · ${summary(conflict.nutrients)}`
              : "This entry was removed. Your edit was not saved."}
          </p>
          <button
            type="button"
            className={button()}
            onClick={() => onClose(conflict?.date ?? entry.date)}
          >
            Discard draft and refresh
          </button>
        </>
      ) : (
        <div className="row">
          <button
            type="submit"
            className={button()}
            disabled={!preview || !changed || busy}
          >
            {pending ? "Retry edit" : "Save changes"}
          </button>
          <button
            type="button"
            className={button({ variant: "secondary" })}
            disabled={Boolean(pending)}
            onClick={() => onClose()}
          >
            Cancel
          </button>
        </div>
      )}
    </form>
  );
}
