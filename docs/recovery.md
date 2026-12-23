# Backup and recovery

Run these commands from the application directory on the host, as the account
that runs the service. Use the same `LEDGER_PATH` as the service. The default
is `./data/macro-scan.db`. No recovery endpoint is exposed over HTTP.

## Make a backup

Check each open device for pending saves, edits or target changes. Resolve
uncertain writes before a planned recovery. Only committed server data is
visible to a scheduled task. A browser can still hold an unconfirmed change.

```sh
export BACKUP_DIR="$HOME/Library/Application Support/MacroScan-backups"
npm run backup
```

The command prints a new private folder under `BACKUP_DIR` (default
`./backups`). It takes one consistent SQLite read while the app can run.
It rebuilds the rows in logging order and verifies snapshots, mutation
receipts, deletion markers, revisions, settings, counts and unrounded daily
totals. Schema 5 includes the full product revision history keyed by normalized
GTIN or generic USDA ID. Recovery validates product identities and revision
sequences before replacing the live database.

Keep the entire folder together. It contains a standalone `ledger.db` with
its `manifest.json` and a self-contained `ledger.json` in MacroScan format 2.
The manifest records the schema version, counts, daily totals and a SHA-256
digest of the ordered rows. These checks detect damage. Only restore from a
trusted source, since anyone who can replace the archive can recompute its
digest. Configuration and browser copy history stay outside the archive.

Keep the backup root outside the application release, served files and Git.
Copy completed folders to separate encrypted storage and verify the copy
using the preview command below. For example, on a mounted encrypted volume
use `ditto "$bundle" "$volume/$(basename "$bundle")"` with the two variables
set to the completed folder and destination directory. Files contain private
food history in plaintext. Monitor free space and retain multiple known-good
copies. The command never prunes backups.

## Schedule a daily backup on macOS

Adapt [the launch agent template](daily-backup.plist.example) with absolute
paths for the installed Node executable, application directory, recovery
script, live database and private backup directory. Use `command -v node`
to locate Node. Launch agents do not expand shell variables. Save the filled
template outside the repository. Use a stable application path across updates.
The default schedule is 03:15 local time while the account is logged in.

```sh
agent="$HOME/Library/LaunchAgents/org.macroscan.backup.plist"
plutil -lint "$agent"
launchctl bootstrap "gui/$(id -u)" "$agent"
launchctl kickstart "gui/$(id -u)/org.macroscan.backup"
launchctl print "gui/$(id -u)/org.macroscan.backup"
```

Check for exit code zero and a new verified folder. Run the preview against
that folder. On Linux, a daily systemd timer can run the same Node command
with the same working directory and environment.

## Verify and restore

Set `bundle` to the folder you want to recover. The first two commands are
alternative previews. Each rebuilds a temporary database and reports counts
without replacing the destination. Use the JSON file alone for portability.

```sh
npm run restore -- "$bundle/ledger.json"
npm run restore -- "$bundle/ledger.db"
```

1. Check the printed counts, backup date and destination. To rehearse, point
   `LEDGER_PATH` at a fresh file in a private temporary directory.
2. Stop the application service, including automatic restarts, and close all
   other database clients. A running MacroScan service holds a shared lock.
   Recovery needs exclusive access. Leave SQLite journal files intact.
   If sidecars remain, allow SQLite to recover or checkpoint the database
   and close cleanly before retrying.
3. Run `npm run restore -- "$bundle/ledger.json" --confirm` (or use
   `ledger.db`). The command verifies the archive again, saves a verified
   rollback bundle under `rollback/` beside an existing ledger, then replaces
   the file by a same-filesystem rename. A fresh destination has no rollback
   copy. An unreadable live ledger blocks replacement. Preserve it and restore
   to a fresh path instead.
4. Restart the service. Reload every device, check targets, recent portions
   and daily totals, then use **Copy day** to start fresh copy history.
   Older tabs are blocked on the next ledger request. Review unconfirmed
   operations against the restored day before entering them again.
5. To roll back, preview the printed rollback bundle, stop the service and
   repeat the confirmed restore with that bundle. Writes made since the
   selected snapshot will no longer appear in the active database.

These commands also read format 1 / schema 4 bundles and start with an empty
product cache. Use the current recovery tools for schema 5. Historical
migration copies lack a manifest. Keep those originals intact and upgrade
a separate working copy before creating a recovery bundle.
