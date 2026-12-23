import { cachedProduct, productKey } from "../domain/product.ts";
import type { Product } from "../adapters/off.ts";
import { historyNamespace } from "../ui/ledgerFetch.ts";

// SQLite is authoritative. A device that denies storage can still use the host.
function access(
  identity: string,
  product?: Product,
): Promise<Product | undefined> {
  const key = `${historyNamespace()}:${identity}`;
  return new Promise<Product | undefined>((resolve, reject) => {
    const request = indexedDB.open("macroscan-products", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("products");
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Storage blocked"));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction(
          "products",
          product ? "readwrite" : "readonly",
        );
        const store = tx.objectStore("products");
        const read = store.get(key);
        let result: Product | undefined;
        read.onsuccess = () => {
          result = cachedProduct(read.result, identity);
          if (
            product?.cache &&
            // A new host database restarts revisions under a new ID.
            (result?.cache?.id !== product.cache.id ||
              result.cache.revision < product.cache.revision)
          )
            store.put(product, key);
        };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  }).catch(() => undefined);
}
export function readProduct(identity: string) {
  return access(identity);
}
export async function rememberProduct(product: Product) {
  const identity = productKey(product);
  if (identity && product.cache && cachedProduct(product, identity))
    await access(identity, product);
}
