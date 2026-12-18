import { ledgerFetch } from "./ledgerFetch.ts";
import { useEffect, useRef, useState } from "react";
import { button, fieldInput } from "../../styled-system/recipes";
import {
  macros,
  settingsSchema,
  targetsSchema,
  type Day,
  type Settings,
  type SettingsWrite,
} from "../domain/ledger.ts";

const metrics = [
  { key: "kcal", name: "Calories", unit: "kcal" },
  { key: "protein", name: "Protein", unit: "g" },
  { key: "carbs", name: "Carbs", unit: "g" },
  { key: "fat", name: "Fat", unit: "g" },
] as const;

type Targets = Settings["targets"];
type Draft = Record<keyof Targets, string>;

async function readSettings(controller = new AbortController()) {
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await ledgerFetch("/api/settings", {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("Settings unavailable");
    return settingsSchema.parse(await response.json());
  } finally {
    clearTimeout(timeout);
  }
}

function TargetProgress({
  metric,
  total,
  target,
}: Readonly<{
  metric: (typeof metrics)[number];
  total: number;
  target: number;
}>) {
  const { name, unit } = metric;
  return (
    <>
      <small className="target-value">
        of {target} {unit}
      </small>
      {target > 0 && (
        <progress
          aria-label={`${name} target`}
          max={target}
          value={Math.min(total, target)}
          aria-valuetext={`${Number(total.toFixed(2))} of ${target} ${unit}`}
        />
      )}
    </>
  );
}

function targetDraft(targets: Targets): Draft {
  return {
    kcal: String(targets.kcal ?? ""),
    protein: String(targets.protein ?? ""),
    carbs: String(targets.carbs ?? ""),
    fat: String(targets.fat ?? ""),
  };
}

function TargetEditor({
  settings,
  onConflict,
  onClose,
}: Readonly<{
  settings: Settings;
  onConflict: (current: Settings) => void;
  onClose: (saved?: Settings, notice?: string) => void;
}>) {
  const [draft, setDraft] = useState(() => targetDraft(settings.targets));
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<SettingsWrite | null>(null);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const saving = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.focus();
  }, []);
  const targets = targetsSchema.safeParse(
    Object.fromEntries(
      metrics.map(({ key }) => [
        key,
        draft[key] === "" ? null : Number(draft[key]),
      ]),
    ),
  );
  const changed =
    targets.success &&
    metrics.some(({ key }) => targets.data[key] !== settings.targets[key]);

  async function save() {
    if (saving.current || !targets.success || !changed) return;
    const write = pending ?? {
      expectedRevision: settings.revision,
      key: crypto.randomUUID(),
      targets: targets.data,
    };
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await ledgerFetch("/api/settings", {
        method: "PUT",
        signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json", "X-MacroScan": "1" },
        body: JSON.stringify(write),
      });
      if (response.status === 409) {
        const result = await response.json();
        onConflict(settingsSchema.parse(result.current));
        setConflict(true);
        setPending(null);
        return;
      }
      if (!pending && [400, 403, 404, 422].includes(response.status)) {
        setError("Could not save targets. Check the values and connection.");
        return;
      }
      if (!response.ok) throw new Error("Save unconfirmed");
      const saved = settingsSchema.parse(await response.json());
      // A retry can acknowledge an earlier save after another device changed it.
      const latest = pending ? await readSettings().catch(() => null) : saved;
      if (!latest) {
        onClose(
          saved,
          "Daily targets saved. Refresh to check for newer changes.",
        );
        return;
      }
      onClose(
        latest,
        latest.revision === saved.revision
          ? "Daily targets saved."
          : "Targets changed again. Showing the latest saved values.",
      );
    } catch {
      setPending(write);
      setError(
        "Save not confirmed. Retry to check the result, or close and refresh before editing again.",
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const saveLabel = conflict ? "Replace targets" : "Save targets";
  return (
    <form
      className="targets"
      ref={form}
      tabIndex={-1}
      aria-label="Daily targets"
      onSubmit={(event) => {
        event.preventDefault();
        return save();
      }}
    >
      <fieldset disabled={busy || Boolean(pending)}>
        <legend>Daily targets</legend>
        <p>Applies to every day. Leave a field blank to remove its target.</p>
        {conflict && (
          <p role="alert">
            Targets changed on another device. Compare your draft with the saved
            values before replacing them.
          </p>
        )}
        <div className="pair">
          {metrics.map(({ key, name, unit }) => (
            <label key={key}>
              <span>
                {name} ({unit})
              </span>
              <input
                className={fieldInput()}
                type="number"
                min="0"
                max="1000000000"
                step="any"
                inputMode="decimal"
                value={draft[key]}
                onChange={(event) =>
                  setDraft({ ...draft, [key]: event.target.value })
                }
              />
              {conflict && <small>Saved {settings.targets[key] ?? "—"}</small>}
            </label>
          ))}
        </div>
      </fieldset>
      {!targets.success && (
        <p role="alert">
          Enter a nonnegative number up to 1,000,000,000 or leave the target
          blank.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <button type="submit" className={button()} disabled={busy || !changed}>
          {pending ? "Retry save" : saveLabel}
        </button>
        <button
          className={button({ variant: "secondary" })}
          type="button"
          disabled={busy}
          onClick={() =>
            onClose(
              pending ? undefined : settings,
              pending ? "Save unconfirmed. Refresh to check your targets." : "",
            )
          }
        >
          {pending ? "Close" : "Cancel"}
        </button>
      </div>
    </form>
  );
}

export function DailyTotals({
  totals,
  disabled,
  editing,
  onEditing,
}: Readonly<{
  totals: Day["totals"];
  disabled: boolean;
  editing: boolean;
  onEditing: (editing: boolean) => void;
}>) {
  const [settings, setSettings] = useState<Settings>();
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    readSettings(controller).then(
      (value) => {
        if (active) setSettings(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, []);
  useEffect(() => {
    if (!editing && restoreFocus.current) {
      toggle.current?.focus();
      restoreFocus.current = false;
    }
  }, [editing]);
  const values = macros(totals);
  const hasTargets =
    settings && metrics.some(({ key }) => settings.targets[key] !== null);
  return (
    <>
      <dl className={hasTargets ? "with-targets" : undefined}>
        {metrics.map((metric, index) => {
          const { key, name, unit } = metric;
          const target = settings?.targets[key];
          return (
            <div key={key}>
              <dt>{name}</dt>
              <dd>
                {values[index]} <small>{unit}</small>
                {target != null && (
                  <TargetProgress
                    metric={metric}
                    total={totals[key]}
                    target={target}
                  />
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="target-actions">
        {failed && (
          <output>Targets unavailable. Tap Refresh to try again.</output>
        )}
        {settings &&
          (editing ? (
            <TargetEditor
              settings={settings}
              onConflict={setSettings}
              onClose={(saved, message) => {
                setSettings(saved);
                setNotice(message ?? "");
                restoreFocus.current = Boolean(saved);
                onEditing(false);
              }}
            />
          ) : (
            <button
              type="button"
              ref={toggle}
              className={button({ variant: "secondary" })}
              disabled={disabled}
              onClick={() => {
                setNotice("");
                onEditing(true);
              }}
            >
              {hasTargets ? "Edit targets" : "Set targets"}
            </button>
          ))}
        <span aria-live="polite" aria-atomic="true">
          {notice}
        </span>
      </div>
    </>
  );
}
