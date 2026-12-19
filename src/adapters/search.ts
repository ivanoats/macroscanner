import { z } from "zod";
import { barcode } from "../domain/barcode.ts";

export const searchSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[\p{L}\p{M}\p{N} &.'’,-]+$/u)
    .refine((s) => /[\p{L}\p{N}]/u.test(s)),
});
const hit = z.object({
  code: z.string().regex(/^\d{8}$|^\d{12,13}$/),
  product_name: z.string().trim().min(1).max(180),
  brands: z.array(z.string().max(100)).nullish(),
});
export type Match = { name: string; brand: string; code: string };

export async function searchFoods(query: string, request: typeof fetch) {
  const url = new URL("https://search.openfoodfacts.org/search");
  url.searchParams.set("q", query);
  url.searchParams.set("fields", "code,product_name,brands");
  url.searchParams.set("page_size", "10");
  const response = await request(url.href, {
    headers: { "User-Agent": "MacroScan/0.1 (https://github.com/ivanoats)" },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Search unavailable");
  }
  const data = z
    .object({
      hits: z.array(z.unknown()).max(10),
      timed_out: z.literal(false).optional(),
    })
    .parse(await response.json());
  const items = new Map<string, Match>();
  for (const raw of data.hits) {
    const result = hit.safeParse(raw);
    if (!result.success) continue;
    const { code, product_name, brands } = result.data;
    const parsed = barcode(
      code,
      code.length === 8 ? "EAN_8" : code.length === 12 ? "UPC_A" : "EAN_13",
    );
    if (!parsed) continue;
    const brand = brands?.[0]?.replace(/^[a-z]{2}:/i, "") ?? "";
    items.set(code.padStart(14, "0"), { code, name: product_name, brand });
  }
  return [...items.values()];
}
