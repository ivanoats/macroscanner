import {
  createEntry,
  total,
  type Day,
  type Entry,
  type Repeat,
  type Write,
} from "../domain/ledger.ts";
import { historyNamespace } from "../ui/ledgerFetch.ts";

export type Addition = Write | Repeat;
export type Job = {
  scope: string;
  write: Addition;
  entry: Entry;
  state: "unsent" | "uncertain" | "rejected";
};
export function snapshot(write: Addition, source?: Entry): Job {
  const { id, date, timeZone, capturedAt } = write;
  let entry: Entry;
  if ("repeatOf" in write) {
    if (
      !source ||
      source.id !== write.repeatOf ||
      source.revision !== write.sourceRevision
    )
      throw Error("Missing original portion");
    entry = {
      ...source,
      id,
      date,
      timeZone,
      capturedAt,
      revision: 1,
      repeatOf: source.id,
    };
  } else
    entry = createEntry(
      write,
      Boolean(write.catalog && !write.catalog.corrected),
    );
  return { scope: historyNamespace(), write, entry, state: "unsent" };
}

function transaction<T>(
  name: "views" | "jobs",
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, done: (value: T) => void) => void,
) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open("macroscan-offline", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("views");
      open.result.createObjectStore("jobs");
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(name, mode);
        let result: T;
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => resolve(result);
        run(tx.objectStore(name), (value) => {
          result = value;
        });
      } catch (e) {
        reject(e);
      } finally {
        db.close();
      }
    };
  });
}
export function storeView(key: string, value: Day | Entry[]) {
  const scoped = `${historyNamespace()}:${key}`;
  return transaction<undefined>("views", "readwrite", (store) =>
    store.put({ value, at: Date.now() }, scoped),
  ).catch(() => undefined);
}
export function view<T extends Day | Entry[]>(key: string) {
  const scoped = `${historyNamespace()}:${key}`;
  return transaction<{ value: T; at: number } | undefined>(
    "views",
    "readonly",
    (store, done) => {
      const read = store.get(scoped);
      read.onsuccess = () => done(read.result);
    },
  ).catch(() => undefined);
}
export function listJobs() {
  return transaction<Job[]>("jobs", "readonly", (store, done) => {
    const read = store.getAll();
    read.onsuccess = () =>
      done(
        read.result.sort((a: Job, b: Job) =>
          a.entry.capturedAt.localeCompare(b.entry.capturedAt),
        ),
      );
  });
}
export function enqueue(job: Job) {
  return transaction<undefined>("jobs", "readwrite", (store) =>
    store.add(job, job.write.key),
  );
}
// Check and change state in one transaction so a second tab cannot cancel a send.
export function transition(
  key: string,
  action: "send" | "cancel" | "reject" | "ack" | "dismiss",
) {
  const scope = historyNamespace();
  return transaction<boolean>("jobs", "readwrite", (store, done) => {
    const read = store.get(key);
    read.onsuccess = () => {
      const job: Job | undefined = read.result;
      if (!job) return done(false);
      if (action === "dismiss" && scope !== job.scope) {
        store.delete(key);
        return done(true);
      }
      if (job.scope !== scope) return done(false);
      if (action === "cancel") {
        if (job.state === "uncertain") return done(false);
        store.delete(key);
      } else if (action === "send") {
        if (job.state === "rejected") return done(false);
        store.put({ ...job, state: "uncertain" }, key);
      } else if (action === "reject")
        store.put({ ...job, state: "rejected" }, key);
      else if (action === "ack") store.delete(key);
      else return done(false);
      return done(true);
    };
  });
}
export function withPending(day: Day, jobs: Job[]): Day {
  const entries = new Map(day.entries.map((entry) => [entry.id, entry]));
  for (const job of jobs)
    if (
      job.scope === historyNamespace() &&
      job.state !== "rejected" &&
      job.entry.date === day.date &&
      !entries.has(job.entry.id)
    )
      entries.set(job.entry.id, job.entry);
  const items = [...entries.values()];
  return { ...day, entries: items, totals: total(items) };
}
