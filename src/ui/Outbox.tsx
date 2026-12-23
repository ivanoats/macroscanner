import { useState } from "react";
import { button, card } from "../../styled-system/recipes";
import { summary, portionText } from "../domain/ledger.ts";
import { historyNamespace, canSync } from "./ledgerFetch.ts";
import { listJobs, transition, type Job } from "../storage/offline.ts";
import { sendEntry } from "./entryRequest.ts";

export async function replay() {
  let changed = false;
  for (const job of await listJobs()) {
    if (
      !canSync() ||
      job.scope !== historyNamespace() ||
      job.state === "rejected"
    )
      continue;
    const { write } = job;
    if (!(await transition(write.key, "send"))) continue;
    try {
      const response = await sendEntry(write);
      if (response.ok && (await response.json()).id === write.id) {
        await transition(write.key, "ack");
        changed = true;
      } else if ([400, 404, 409, 422].includes(response.status)) {
        await transition(write.key, "reject");
        changed = true;
      } else break;
    } catch {
      break;
    }
  }
  return changed;
}

export function Outbox({
  jobs,
  disabled,
  retry,
  reload,
}: {
  jobs: Job[];
  disabled: boolean;
  retry: () => void;
  reload: () => Promise<void>;
}) {
  const [reviewed, setReviewed] = useState<string | null>(null);
  if (!jobs.length) return null;
  const active = jobs.some(
    (j) => j.scope === historyNamespace() && j.state !== "rejected",
  );
  return (
    <section className={card()} aria-label="Pending additions">
      <strong>On this device</strong>
      <small>
        Backups exclude unsent entries. Clearing site data can erase them.
      </small>
      {jobs.map(({ write, entry, state, scope }) => {
        const old = scope !== historyNamespace();
        return (
          <div key={write.key}>
            <b>{entry.snapshot.name}</b> · {entry.date} · {portionText(entry)} ·{" "}
            {summary(entry.nutrients)}
            <p>
              {old
                ? "Before restore. Compare with the restored day and re-enter if missing."
                : state === "rejected"
                  ? "Rejected. Review the label or repeat the latest portion, then remove this draft."
                  : state === "unsent"
                    ? "Pending · not sent"
                    : "Pending · delivery unconfirmed"}
            </p>
            {(old || state !== "uncertain") && (
              <button
                type="button"
                className={button({ variant: "secondary" })}
                disabled={disabled}
                onClick={async () => {
                  if (old && reviewed !== write.key) {
                    setReviewed(write.key);
                    return;
                  }
                  setReviewed(null);
                  await transition(write.key, old ? "dismiss" : "cancel");
                  await reload();
                }}
              >
                {old
                  ? reviewed === write.key
                    ? "Confirm discard"
                    : "Discard reviewed draft"
                  : state === "rejected"
                    ? "Remove draft"
                    : "Cancel unsent entry"}
              </button>
            )}
          </div>
        );
      })}
      {active && (
        <button
          type="button"
          className={button()}
          disabled={disabled}
          onClick={retry}
        >
          Retry save
        </button>
      )}
    </section>
  );
}
