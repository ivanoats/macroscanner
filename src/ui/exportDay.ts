import { historyNamespace } from "./ledgerFetch.ts";
import { z } from "zod";
import {
  daySchema,
  markdown,
  total,
  type Day,
  type ExportKind,
} from "../domain/ledger.ts";

const revisions = z.record(z.uuid(), z.int().positive());
const historySchema = z.object({ date: daySchema, after: revisions });
const key = (date: string) => `macroscan.copied.${historyNamespace()}.${date}`;

export function readHistory(date: string) {
  try {
    return localStorage.getItem(key(date));
  } catch {
    return null;
  }
}

function parse(raw: string | null) {
  try {
    return raw && revisions.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export type CopyText = {
  kind: ExportKind;
  text: string;
  checkpoint?: z.infer<typeof historySchema> & { before: string | null };
};

export function prepare(
  day: Day,
  kind: ExportKind,
  before = readHistory(day.date),
): CopyText | string {
  if (kind === "partial" || kind === "item")
    return { kind, text: markdown(day, kind) };
  if (kind === "additions" && !navigator.locks)
    return "Copy history unavailable. Use Copy day.";
  const current = Object.fromEntries(
    day.entries.map((e) => [e.id, e.revision]),
  );
  const checkpoint = { date: day.date, before, after: current };
  if (kind === "day") return { kind, text: markdown(day), checkpoint };
  const previous = parse(before);
  if (!previous) return "Use Copy day first on this device.";
  if (
    Object.entries(previous).some(([id, revision]) => current[id] !== revision)
  )
    return "A copied entry changed or was removed. Use Copy day to replace the snapshot.";
  const entries = day.entries.filter((e) => !Object.hasOwn(previous, e.id));
  if (!entries.length) return "No new entries to copy.";
  return {
    kind,
    text: markdown({ ...day, entries, totals: total(entries) }, kind),
    checkpoint,
  };
}

const success = {
  day: "Day copied",
  additions: "New entries copied",
  item: "Item copied",
  partial: "Partial day copied",
};

const unavailable =
  "Copied, but copy history could not be updated. Use Copy day next time.";

function saveHistory(
  date: string,
  before: string | null,
  after: Record<string, number>,
  kind: ExportKind,
) {
  if (readHistory(date) !== before)
    return "Copy history changed in another tab. Use Copy day to restart.";
  try {
    localStorage.setItem(key(date), JSON.stringify(after));
    return success[kind];
  } catch {
    // A stale checkpoint would include the same additions in the next copy.
    if (before && readHistory(date) === before)
      localStorage.removeItem(key(date));
    return unavailable;
  }
}

export async function confirmCopy({ kind, checkpoint }: CopyText) {
  if (!checkpoint) return success[kind];
  const checked = historySchema.safeParse(checkpoint);
  if (!checked.success)
    return "Invalid copy history. Refresh and use Copy day.";
  const { date, after } = checked.data;
  if (!navigator.locks) return unavailable;
  try {
    return await navigator.locks.request(key(date), () =>
      saveHistory(date, checkpoint.before, after, kind),
    );
  } catch {
    return unavailable;
  }
}

// Safari needs the clipboard request inside the tap, before the day fetch resolves.
export async function copyText(result: Promise<CopyText | string>) {
  let copied = false;
  if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    const blob = result.then((value) => {
      if (typeof value === "string") throw new Error("Nothing to copy");
      return new Blob([value.text], { type: "text/plain" });
    });
    // A synchronous permission failure can leave the blob promise unconsumed.
    blob.catch(() => undefined);
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/plain": blob }),
      ]);
      copied = true;
    } catch {
      // Offer selectable text only when the export was valid.
    }
  }
  const value = await result;
  if (typeof value === "string") return value;
  return copied ? confirmCopy(value) : value;
}
