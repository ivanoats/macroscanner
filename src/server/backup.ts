import { randomInt } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  parseArchive,
  rebuild,
  snapshotLedger,
  snapshotConnection,
} from "./archive.ts";
import { ledgerLock } from "./ledgerLock.ts";

function privateDirectory(path: string) {
  // Resolve existing ancestors before creating anything under a symlink.
  let parent = resolve(path);
  while (!existsSync(parent)) parent = dirname(parent);
  const directory = resolve(
    realpathSync(parent),
    relative(parent, resolve(path)),
  );
  const dist = existsSync("dist") ? realpathSync("dist") : resolve("dist");
  for (let ancestor = parent; ; ancestor = dirname(ancestor)) {
    const resolved = realpathSync(ancestor);
    if (
      resolved === dist ||
      resolved.startsWith(dist + sep) ||
      ancestor === resolve("dist")
    )
      throw new Error("Keep ledger files outside dist");
    if (ancestor === dirname(ancestor)) break;
  }
  if (directory === dist || directory.startsWith(dist + sep))
    throw new Error("Keep ledger files outside dist");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

function ledgerPath(path: string) {
  if (!path || path === ":memory:")
    throw new Error("A file-backed ledger is required");
  const file = join(privateDirectory(dirname(path)), basename(path));
  if (existsSync(file)) {
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1)
      throw new Error("Expected a regular ledger file");
  }
  return file;
}

function stage(directory: string, prefix: string) {
  const folder = mkdtempSync(join(directory, prefix));
  const file = join(folder, "ledger.db");
  closeSync(openSync(file, "wx", 0o600));
  return { folder, file };
}

function saveBundle(
  archive: ReturnType<typeof snapshotLedger>,
  directory: string,
) {
  const { folder, file } = stage(directory, ".building-");
  try {
    rebuild(file, archive);
    if (!archive.rows.products) archive = snapshotLedger(file);
    rmSync(`${file}.guard.db`, { force: true });
    const options = { mode: 0o600, flag: "wx", flush: true };
    writeFileSync(
      join(folder, "ledger.json"),
      JSON.stringify(archive),
      options,
    );
    writeFileSync(
      join(folder, "manifest.json"),
      JSON.stringify(archive.manifest),
      options,
    );
    const destination = join(
      directory,
      `macroscan-${new Date().toISOString().replaceAll(":", "-")}-${crypto.randomUUID()}`,
    );
    renameSync(folder, destination);
    return destination;
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

export function backup(path: string, directory: string) {
  const file = ledgerPath(path);
  if (!existsSync(file)) throw new Error("Ledger does not exist");
  const lock = ledgerLock(file);
  try {
    return saveBundle(snapshotLedger(file), privateDirectory(directory));
  } finally {
    lock?.close();
  }
}

function load(source: string) {
  if (source.endsWith(".json"))
    return parseArchive(JSON.parse(readFileSync(source, "utf8")));
  if (!source.endsWith(".db"))
    throw new Error("Select ledger.db or ledger.json");
  const { rows } = snapshotLedger(source);
  const manifest = JSON.parse(
    readFileSync(join(dirname(source), "manifest.json"), "utf8"),
  );
  return parseArchive({ rows, manifest });
}

function checkSidecars(file: string) {
  if (["-wal", "-shm", "-journal"].some((suffix) => existsSync(file + suffix)))
    throw new Error(
      "SQLite sidecars present. Close all connections and checkpoint before restoring.",
    );
}

export function restore(path: string, source: string, confirm = false) {
  const archive = load(source);
  const file = ledgerPath(path);
  const { folder, file: temporary } = stage(dirname(file), ".restore-");
  try {
    rebuild(temporary, archive);
    const counts = archive.manifest.counts;
    if (!confirm) return { counts, restored: false };
    const lock = ledgerLock(file, true);
    try {
      checkSidecars(file);
      const live = existsSync(file) ? new DatabaseSync(file) : null;
      try {
        live?.exec("PRAGMA trusted_schema=OFF; BEGIN EXCLUSIVE");
        const rollback = live
          ? saveBundle(
              snapshotConnection(live),
              privateDirectory(join(dirname(file), "rollback")),
            )
          : null;
        const db = new DatabaseSync(temporary);
        try {
          db.exec(`PRAGMA application_id=${randomInt(1, 0x80000000)}`);
        } finally {
          db.close();
        }
        checkSidecars(file);
        renameSync(temporary, file);
        return { counts, restored: true, rollback };
      } finally {
        live?.close();
      }
    } finally {
      lock?.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
