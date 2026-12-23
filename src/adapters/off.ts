import type { Barcode } from "../domain/barcode.ts";

import { nutrition } from "./offNutrition.ts";
const fields = [
  "product_name",
  "code",
  "brands",
  "serving_size",
  "serving_quantity",
  "serving_quantity_unit",
  "product_quantity_unit",
  "quantity",
  "nutrition_data_per",
  "nutriments",
].join(",");

export async function lookup(code: Barcode, request = fetch) {
  const signal = AbortSignal.timeout(6000);
  let status: "not_found" | "incomplete" | "unavailable" = "not_found";
  try {
    for (const candidate of code.candidates) {
      const response = await request(
        `https://world.openfoodfacts.org/api/v2/product/${candidate}.json?fields=${fields}`,
        {
          headers: {
            "User-Agent": "MacroScan/0.1 (https://github.com/ivanoats)",
          },
          signal,
          redirect: "error",
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404) continue;
        if (response.status < 500 || response.headers.has("retry-after"))
          return { status: "unavailable" } as const;
        status = "unavailable";
        continue;
      }
      const data = await response.json();
      if (data?.status === 0) continue;
      const product = data?.product;
      if (
        data?.status !== 1 ||
        !code.candidates.includes(product?.code) ||
        typeof product.product_name !== "string" ||
        !product.product_name.trim()
      ) {
        if (status !== "unavailable") status = "incomplete";
        continue;
      }
      return {
        status: "found",
        name: product.product_name.trim(),
        brand: typeof product.brands === "string" ? product.brands : "",
        code: String(product.code),
        capturedAt: new Date().toISOString(),
        nutrition: nutrition(product),
      } as const;
    }
    return { status } as const;
  } catch {
    return { status: "unavailable" } as const;
  }
}
type Lookup = Awaited<ReturnType<typeof lookup>>;
export type Product = Extract<Lookup, { status: "found" }> & {
  cache?: { id: string; revision: number; manual: boolean; confirmed: boolean };
  manualBarcode?: true;
  proposedFor?: number;
  // A source failed, so a better or competing record may exist.
  partial?: true;
  gtin14?: string;
  portions?: { label: string; grams: number }[];
};

export type Result =
  | Exclude<Lookup, { status: "found" }>
  | Product
  | { status: "choices"; items: Product[] };
