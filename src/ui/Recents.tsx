import { useEffect, useState } from "react";
import { button, card } from "../../styled-system/recipes";
import {
  portionText,
  sourceName,
  type Entry,
  type Day,
} from "../domain/ledger.ts";

type Props = {
  day: Day;
  disabled: boolean;
  repeat: (entry: Entry) => void;
};
export function Recents({ day, disabled, repeat }: Props) {
  const [items, setItems] = useState<Entry[]>([]);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/recent", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Recents unavailable");
        const recent: Entry[] = await response.json();
        if (!Array.isArray(recent)) throw new Error("Invalid recents");
        if (!controller.signal.aborted) {
          setItems(recent);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [day]);
  if (failed)
    return <p role="status">Recents unavailable. Tap Refresh to try again.</p>;
  if (!items.length) return null;
  return (
    <section className={card()} aria-labelledby="recents-title">
      <h2 id="recents-title">Recents</h2>
      <p>Repeat a saved portion on {day.date}.</p>
      {items.slice(0, expanded ? items.length : 3).map((entry) => (
        <div key={entry.id} className="recent row">
          <div>
            <strong>{entry.snapshot.name}</strong>
            <br />
            <small>
              {portionText(entry)} · {entry.nutrients.kcal.toFixed(0)} kcal
              <br />
              {sourceName(entry)} ·{" "}
              {entry.snapshot.provenance.verification === "label_confirmed"
                ? "Label confirmed"
                : "Unverified"}
            </small>
          </div>
          <button
            type="button"
            className={button({ variant: "secondary" })}
            disabled={disabled}
            aria-label={`Repeat ${entry.snapshot.name}, ${portionText(entry)}`}
            onClick={() => repeat(entry)}
          >
            Repeat
          </button>
        </div>
      ))}
      {items.length > 3 && (
        <button
          type="button"
          className={button({ variant: "secondary" })}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show fewer" : "Show all recent foods"}
        </button>
      )}
    </section>
  );
}
