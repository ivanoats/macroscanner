import { resolve } from "node:path";
import { backup, restore } from "./backup.ts";

process.umask(0o077);
const ledger = process.env.LEDGER_PATH ?? "./data/macro-scan.db";
const [command, source, flag, ...extra] = process.argv.slice(2);
try {
  if (command === "backup" && source === undefined) {
    console.warn(
      "Only committed changes are included. Review pending saves on every device.",
    );
    console.log(
      "Verified backup",
      backup(ledger, process.env.BACKUP_DIR ?? "./backups"),
    );
  } else if (
    command === "restore" &&
    source &&
    !extra.length &&
    (flag === undefined || flag === "--confirm")
  ) {
    console.log("Restore source", resolve(source));
    console.log("Ledger destination", resolve(ledger));
    const result = restore(ledger, source, flag === "--confirm");
    console.log("Verified record counts", result.counts);
    if (!result.restored)
      console.log(
        "Preview only. Stop the service and repeat with --confirm to restore.",
      );
    else {
      if (result.rollback) console.log("Rollback backup", result.rollback);
      console.log(
        "Restored. Reload each device and review outstanding changes before re-entering them.",
      );
    }
  } else
    throw new Error(
      "Use npm run backup or npm run restore -- <ledger.json|ledger.db> [--confirm]",
    );
} catch (error) {
  // Validation errors can contain private food or settings data.
  console.error(
    error instanceof Error && error.name === "Error"
      ? error.message
      : "Recovery failed. Check file access, archive format and integrity.",
  );
  process.exitCode = 1;
}
