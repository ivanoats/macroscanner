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
const key = (date: string) => `macroscan.copied.v1.${date}`;

function read(date: string) {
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

export function prepare(day: Day, kind: ExportKind): CopyText | string {
  if (kind === "partial" || kind === "item")
    return { kind, text: markdown(day, kind) };
  const before = read(day.date);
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

export function confirmCopy({ kind, checkpoint }: CopyText) {
  if (checkpoint) {
    const checked = historySchema.safeParse(checkpoint);
    if (!checked.success)
      return "Invalid copy history. Refresh and use Copy day.";
    const { date, after } = checked.data;
    const { before } = checkpoint;
    if (read(date) !== before)
      return "Copy history changed in another tab. Use Copy day to restart.";
    try {
      localStorage.setItem(key(date), JSON.stringify(after));
    } catch {
      // A stale checkpoint would include the same additions in the next copy.
      try {
        if (before && read(date) === before) localStorage.removeItem(key(date));
      } catch {
        // The browser can block all storage access.
      }
      return "Copied, but copy history could not be updated. Use Copy day next time.";
    }
  }
  return success[kind];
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
