# ADR 002. Share one SQLite ledger

Status is accepted.

## Context

One person logs food on multiple devices. Separate browser databases would
require reconciliation before a day could be copied reliably.

## Decision

Run one Node process against a local SQLite file. Insert the entry, request
and mutation key in one row. Unique entry IDs and keys protect retries.
Fetch the day again before copying. Use the selected calendar date as the
ledger key even when the UTC capture instant falls on a different date.

## Consequences

A second device can refresh the same day. The host must be reachable to save.
The browser loses pending request state on reload. Check the ledger before
re-entering an uncertain save. Future edits will need revision tracking beyond
the current row count. Preserve the database independently of application
builds and back it up before schema changes.
