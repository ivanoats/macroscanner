// Keep the generation that supplied this tab's data for its entire lifetime.
// Never silently attach an outstanding write to a newly restored ledger.
let generation: string | undefined;
export function historyNamespace() {
  return generation && generation !== "0" ? `restored.${generation}` : "v1";
}

export async function ledgerFetch(url: string, options: RequestInit) {
  const headers = new Headers(options.headers);
  if (generation) headers.set("X-MacroScan-Generation", generation);
  const response = await fetch(url, { ...options, headers });
  const current = response.headers.get("X-MacroScan-Generation");
  if (current !== null && /^\d{1,10}$/.test(current)) {
    if (
      (generation !== undefined && current !== generation) ||
      response.status === 412
    ) {
      window.dispatchEvent(new Event("macroscan-restored"));
      throw new Error("Ledger restored");
    }
    generation = current;
  }
  return response;
}
