import { z } from "zod";
import { daySchema } from "../domain/ledger.ts";

type Route =
  "lookup" | "settings" | "recent" | { day: string } | { entry: string };

function endpoint(route: Route) {
  if (route === "lookup") return "/api/lookup";
  if (route === "settings") return "/api/settings";
  if (route === "recent") return "/api/recent";
  if ("day" in route) return `/api/days/${daySchema.parse(route.day)}`;
  return `/api/entries/${z.uuid().parse(route.entry)}`;
}

// Keep the generation that supplied this tab's data for its entire lifetime.
// Never silently attach an outstanding write to a newly restored ledger.
let generation: string | undefined;
let restored = false;
const lastScope = "macroscan.last-generation";
function previousGeneration() {
  try {
    return localStorage.getItem(lastScope) ?? undefined;
  } catch {
    return undefined;
  }
}
export function canSync() {
  return !restored && generation !== undefined;
}
export function historyNamespace() {
  const active = generation ?? previousGeneration();
  return active && active !== "0" ? `restored.${active}` : "v1";
}

export async function ledgerFetch(route: Route, options: RequestInit) {
  if (restored) throw new Error("Ledger restored");
  if (
    route !== "lookup" &&
    options.method &&
    options.method !== "GET" &&
    !generation
  )
    throw new Error("Load the ledger before saving");
  const headers = new Headers(options.headers);
  if (generation) headers.set("X-MacroScan-Generation", generation);
  const response = await fetch(endpoint(route), {
    ...options,
    headers,
    redirect: "error",
  });
  if (restored) throw new Error("Ledger restored");
  const current = response.headers.get("X-MacroScan-Generation");
  if (current !== null && /^\d{1,10}$/.test(current)) {
    if (
      (generation !== undefined && current !== generation) ||
      response.status === 412
    ) {
      restored = true;
      window.dispatchEvent(new Event("macroscan-restored"));
      throw new Error("Ledger restored");
    }
    generation = current;
    try {
      if (current === "0") localStorage.removeItem(lastScope);
      else localStorage.setItem(lastScope, current);
    } catch {
      /* Private browsing may deny storage. */
    }
  }
  return response;
}
