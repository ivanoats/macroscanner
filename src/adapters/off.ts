import type { Barcode } from "../domain/barcode.ts";

// Phase 0 verifies identity only. A match is not a validated nutrition profile.
export async function lookup(code: Barcode, request = fetch) {
  try {
    for (const candidate of code.candidates) {
      const response = await request(
        "https://world.openfoodfacts.org/api/v2/product/" +
          candidate +
          ".json?fields=product_name,code,brands",
        {
          headers: {
            "User-Agent": "MacroScan/0.1 (https://github.com/ivanoats)",
          },
          signal: AbortSignal.timeout(6000),
          redirect: "error",
        },
      );
      if (response.status === 404) continue;
      if (!response.ok) return { status: "unavailable" } as const;
      const data = await response.json();
      if (data?.status === 0) continue;
      const product = data?.product;
      if (
        data?.status !== 1 ||
        !code.candidates.includes(product?.code) ||
        typeof product.product_name !== "string" ||
        !product.product_name.trim()
      )
        return { status: "incomplete" } as const;
      return {
        status: "found",
        name: product.product_name.trim(),
        brand: typeof product.brands === "string" ? product.brands : "",
        code: product.code,
      } as const;
    }
    return { status: "not_found" } as const;
  } catch {
    return { status: "unavailable" } as const;
  }
}
export type Result = Awaited<ReturnType<typeof lookup>>;
