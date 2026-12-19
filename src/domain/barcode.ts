const lengths = { UPC_A: 12, UPC_E: 8, EAN_8: 8, EAN_13: 13 };
export type Format = keyof typeof lengths;

function expand(code: string) {
  const [n, a, b, c, d, e, f, k] = code;
  if (n !== "0" && n !== "1") return "";
  if (f <= "2") return n + a + b + f + "0000" + c + d + e + k;
  if (f === "3") return n + a + b + c + "00000" + d + e + k;
  if (f === "4") return n + a + b + c + d + "00000" + e + k;
  return n + a + b + c + d + e + "0000" + f + k;
}

export function barcode(input: unknown, format: unknown) {
  if (
    typeof input !== "string" ||
    typeof format !== "string" ||
    !Object.hasOwn(lengths, format)
  )
    return null;
  const raw = input.replace(/[ -]/g, "");
  const kind = format as Format;
  if (raw.length !== lengths[kind] || !/^[0-9]+$/.test(raw) || /^0+$/.test(raw))
    return null;
  const digits = kind === "UPC_E" ? expand(raw) : raw;
  if (!digits || /^0+$/.test(digits)) return null;
  const sum = [...digits]
    .reverse()
    .reduce((s, n, i) => s + Number(n) * (i % 2 ? 3 : 1), 0);
  if (sum % 10) return null;
  const candidates = [digits];
  if (digits.length === 12) candidates.push("0" + digits);
  if (digits.length === 13 && digits.startsWith("0"))
    candidates.push(digits.slice(1));
  return { raw, format: kind, gtin14: digits.padStart(14, "0"), candidates };
}
export type Barcode = NonNullable<ReturnType<typeof barcode>>;

// Catalog codes use EAN-8 for eight digits. Scanner input retains its explicit format.
export function catalogBarcode(code: string) {
  if (code.length === 8) return barcode(code, "EAN_8");
  return barcode(code, code.length === 12 ? "UPC_A" : "EAN_13");
}
