import type { NormalisedDI } from "../../shared/domain";

export function checkDigit(body: string): string {
  let sum = 0;
  for (
    let index = body.length - 1, weight = 3;
    index >= 0;
    index--, weight = 4 - weight
  ) {
    sum += Number(body[index]) * weight;
  }
  return String((10 - (sum % 10)) % 10);
}

export function readDI(
  value: string,
): { value: NormalisedDI } | { reason: string } {
  const digits = value
    .trim()
    .replace(/^\(01\)/, "")
    .replace(/\s/g, "");
  if (!/^(?:\d{8}|\d{12,14})$/.test(digits))
    return { reason: "Unsupported GTIN length or format" };
  if (checkDigit(digits.slice(0, -1)) !== digits.at(-1))
    return { reason: "Invalid GS1 check digit" };
  const gtin = digits.padStart(14, "0");
  return {
    value: { gtin, indicator: gtin[0]!, itemReference: gtin.slice(1, -1) },
  };
}

export function packagingReference(di: NormalisedDI): string {
  return di.indicator === "9" ? "" : di.itemReference;
}
