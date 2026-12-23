import type { Barcode } from "../domain/barcode.ts";
import { brandedLookup } from "./branded.ts";
import { z } from "zod";
import type { Match } from "./search.ts";
import type { Product } from "./off.ts";

const types = ["Survey (FNDDS)", "SR Legacy", "Foundation"] as const;
const food = z.object({
  fdcId: z.int().positive(),
  description: z.string().trim().min(1).max(180),
  dataType: z.enum(types),
});
const nutrient = z.object({
  nutrient: z.object({ id: z.int(), unitName: z.string() }),
  amount: z.number().nonnegative().max(1e9),
});
const portion = z.object({
  gramWeight: z.number().positive().max(1e6),
  portionDescription: z.string().optional(),
  amount: z.number().positive().optional(),
  measureUnit: z.object({ name: z.string() }).nullish(),
  modifier: z.string().optional(),
});
const details = food.extend({
  foodNutrients: z.array(z.unknown()),
  foodPortions: z.array(z.unknown()).optional(),
});

function portions(rows: unknown[]) {
  const options = [];
  for (const raw of rows) {
    const parsed = portion.safeParse(raw);
    if (!parsed.success) continue;
    const { gramWeight, portionDescription, amount, modifier, measureUnit } =
      parsed.data;
    const unit = measureUnit?.name.trim();
    const description = [
      unit?.toLowerCase() === "undetermined" ? "" : unit,
      modifier?.trim(),
    ]
      .filter(Boolean)
      .join(" ");
    const label =
      portionDescription?.trim() ||
      (amount && description ? `${amount} ${description}` : "");
    if (label && label.length <= 90 && !/not specified/i.test(label))
      options.push({ label, grams: gramWeight });
  }
  return options.slice(0, 8);
}

function profile(rows: unknown[]) {
  const nutrients = rows.flatMap((row) => {
    const n = nutrient.safeParse(row);
    return n.success ? [n.data] : [];
  });
  function value(id: number, unit = "g") {
    const matches = nutrients.filter(
      (n) => n.nutrient.id === id && n.nutrient.unitName.toLowerCase() === unit,
    );
    return matches.length === 1 ? matches[0].amount : undefined;
  }
  return {
    kcal: value(1008, "kcal") ?? value(2048, "kcal") ?? value(2047, "kcal"),
    protein: value(1003),
    carbs: value(1005),
    fat: value(1004),
  };
}
export function usdaClient(key: string, request: typeof fetch) {
  let retryAt = 0;
  const pending = new Map<
    string,
    Promise<{ raw: unknown; capturedAt: string }>
  >();
  async function fetchData(path: string, body?: string, signal?: AbortSignal) {
    if (Date.now() < retryAt) throw new Error("Rate limited");
    const response = await request(`https://api.nal.usda.gov/fdc/v1/${path}`, {
      method: body ? "POST" : "GET",
      body,
      headers: {
        "X-Api-Key": key,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      signal: signal ?? AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) return null;
      const retry = response.headers.get("retry-after");
      if (retry || response.status === 429) {
        const until =
          retry && /^\d+$/.test(retry)
            ? Date.now() + Number(retry) * 1000
            : Date.parse(retry ?? "");
        retryAt = Number.isFinite(until) ? until : Date.now() + 60000;
      }
      throw new Error("USDA unavailable");
    }
    return response.json();
  }
  function read(path: string, body?: string, signal?: AbortSignal) {
    const requestId = JSON.stringify([path, body]);
    const existing = pending.get(requestId);
    if (existing) return existing;
    const work = fetchData(path, body, signal)
      .then((raw) => ({ raw, capturedAt: new Date().toISOString() }))
      .finally(() => pending.delete(requestId));
    pending.set(requestId, work);
    return work;
  }
  return {
    branded(code: Barcode) {
      return brandedLookup(code, read, profile);
    },
    async search(query: string) {
      const { raw } = await read(
        "foods/search",
        JSON.stringify({ query, dataType: types, pageSize: 25 }),
      );
      const { foods } = z.object({ foods: z.array(z.unknown()) }).parse(raw);
      const items = new Map<string, Match>();
      for (const row of foods) {
        const match = food.safeParse(row);
        if (!match.success) continue;
        const { fdcId, description, dataType } = match.data;
        const code = `fdc:${fdcId}`;
        items.set(code, { code, name: description, brand: dataType });
      }
      return [...items.values()].slice(0, 12);
    },
    async lookup(
      code: string,
    ): Promise<
      | Product
      | { status: "invalid" | "not_found" | "incomplete" | "unavailable" }
    > {
      if (!/^fdc:[1-9]\d{0,14}$/.test(code)) return { status: "invalid" };
      try {
        const { raw, capturedAt } = await read(`food/${code.slice(4)}`);
        if (raw === null) return { status: "not_found" };
        const data = details.parse(raw);
        if (String(data.fdcId) !== code.slice(4))
          return { status: "unavailable" };
        const values = profile(data.foodNutrients);
        if (Object.values(values).every((v) => v === undefined))
          return { status: "incomplete" };
        return {
          status: "found",
          code,
          name: data.description,
          brand: data.dataType,
          capturedAt,
          portions: portions(data.foodPortions ?? []),
          nutrition: {
            values,
            unit: "g",
            reference: "per100",
            amount: 100,
            suggestedAmount: undefined,
            label: "",
            conflict: false,
          },
        };
      } catch {
        return { status: "unavailable" };
      }
    },
  };
}
