import { existsSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Lock a stable sibling, never the inode that restore will replace. SQLite
// releases the transaction on process exit, including a crashed launch agent.
export function ledgerLock(path: string, exclusive = false) {
  if (path === ":memory:") return null;
  const file = existsSync(path) ? realpathSync(path) : path;
  const lock = new DatabaseSync(`${file}.guard.db`);
  try {
    lock.exec(
      exclusive
        ? "BEGIN EXCLUSIVE"
        : "BEGIN; SELECT count(*) FROM sqlite_schema",
    );
    return lock;
  } catch (cause) {
    lock.close();
    if (!(
      cause instanceof Error &&
      "errcode" in cause &&
      (cause.errcode === 5 || cause.errcode === 6)
    ))
      throw cause;
    throw new Error(
      exclusive
        ? "Ledger in use. Stop the service before restoring."
        : "Restore in progress. Try again after it finishes.",
      {
        cause,
      },
    );
  }
}
