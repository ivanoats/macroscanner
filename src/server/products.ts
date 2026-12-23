import type { DatabaseSync } from "node:sqlite";
import type { Product } from "../adapters/off.ts";
import type { Write } from "../domain/ledger.ts";
import { cachedProduct, productKey } from "../domain/product.ts";

export class ProductConflict extends Error {}
export const productTable = `
CREATE TABLE IF NOT EXISTS products (
  identity TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL,
  PRIMARY KEY(identity,revision)
) STRICT;`;

export function products(db: DatabaseSync) {
  const latest = db.prepare(
    "SELECT snapshot FROM products WHERE identity=? ORDER BY revision DESC LIMIT 1",
  );
  const insert = db.prepare("INSERT INTO products VALUES(?,?,?)");
  function get(key: string) {
    const row = latest.get(key);
    if (!row) return undefined;
    const product = cachedProduct(JSON.parse(String(row.snapshot)), key);
    if (!product) throw new Error("Invalid cached product");
    return product;
  }
  function append(key: string, product: Product) {
    const previous = get(key);
    const validated = cachedProduct(product, key);
    if (
      !product.cache ||
      product.cache.revision !== (previous?.cache?.revision ?? 0) + 1 ||
      (previous && product.cache.id !== previous.cache?.id) ||
      !validated
    )
      throw new Error("Invalid product revision");
    insert.run(key, product.cache.revision, JSON.stringify(validated));
  }
  function remember(key: string, product: Product) {
    const existing = get(key);
    if (existing) return existing;
    const first = {
      ...product,
      cache: {
        id: crypto.randomUUID(),
        revision: 1,
        manual: false,
        confirmed: false,
      },
    };
    if (!cachedProduct(first, key)) return product;
    append(key, first);
    return first;
  }
  function log(input: Write, match: Product | undefined, unchanged: boolean) {
    const { catalog, label } = input;
    if (!catalog || catalog.revision === undefined) return;
    const key = productKey(catalog);
    if (!key) throw new ProductConflict();
    const previous = get(key);
    if ((previous?.cache?.revision ?? 0) !== catalog.revision)
      throw new ProductConflict();
    const manual =
      !unchanged || catalog.corrected || Boolean(match?.cache?.manual);
    const confirmed = label.confirmed;
    if (
      previous &&
      match?.cache &&
      unchanged &&
      confirmed === previous.cache?.confirmed &&
      manual === previous.cache?.manual
    )
      return;
    const { name, unit, amount, kcal, protein, carbs, fat } = label;
    const sameBasis =
      match?.nutrition.amount === amount && match.nutrition.unit === unit;
    const nutrition =
      unchanged && match
        ? { ...match.nutrition, label: match.nutrition.label.slice(0, 500) }
        : {
            amount,
            unit,
            values: { kcal, protein, carbs, fat },
            reference:
              amount === 100 ? catalog.reference : ("serving" as const),
            label: sameBasis ? match.nutrition.label.slice(0, 500) : "",
            suggestedAmount: sameBasis
              ? match.nutrition.suggestedAmount
              : undefined,
            conflict: false,
          };
    append(key, {
      status: "found",
      manualBarcode: catalog.manualBarcode,
      code: catalog.code,
      gtin14: catalog.gtin14,
      capturedAt: catalog.capturedAt,
      name,
      brand: match?.brand.slice(0, 500) ?? "",
      portions: unit === "g" ? match?.portions : undefined,
      nutrition,
      cache: {
        id: previous?.cache?.id ?? crypto.randomUUID(),
        revision: catalog.revision + 1,
        manual,
        confirmed,
      },
    });
  }
  return { get, append, remember, log };
}
