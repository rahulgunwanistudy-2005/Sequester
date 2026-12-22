import type { IdentifierRule } from "../../shared/domain";

export const normalizeIdentifier = (value: string) =>
  value.trim().toUpperCase().replace(/[–—]/g, "-");
export const modelKey = (value: string) =>
  normalizeIdentifier(value).replace(/[^A-Z\d]/g, "");

interface NumericPart {
  prefix: string;
  digits: string;
  suffix: string;
}
function numericPart(value: string): NumericPart | undefined {
  const match = value.match(/^(.*?)(\d+)([^\d]*)$/);
  return match
    ? { prefix: match[1]!, digits: match[2]!, suffix: match[3]! }
    : undefined;
}

const sameShape = (a: NumericPart, b: NumericPart) =>
  a.prefix === b.prefix && a.suffix === b.suffix;
const padded = (v: NumericPart) => /^0\d/.test(v.digits);

export function rangeContains(
  from: string,
  to: string,
  value: string,
): boolean {
  const lower = numericPart(normalizeIdentifier(from));
  const upper = numericPart(normalizeIdentifier(to));
  const candidate = numericPart(normalizeIdentifier(value));
  if (
    !lower ||
    !upper ||
    !candidate ||
    !sameShape(lower, upper) ||
    !sameShape(lower, candidate)
  )
    return false;
  if (
    (padded(lower) || padded(upper) || padded(candidate)) &&
    (lower.digits.length !== upper.digits.length ||
      lower.digits.length !== candidate.digits.length)
  )
    return false;
  const number = BigInt(candidate.digits);
  return number >= BigInt(lower.digits) && number <= BigInt(upper.digits);
}

const identifier = "[A-Z\\d][A-Z\\d._-]{0,95}";
const range = new RegExp(
  `^(${identifier}?)\\s*(?:\\s(?:through|thru|till|to)\\s|[–—]|\\s+-\\s+|(?<=\\d)-(?=\\d))\\s*(${identifier})$`,
  "i",
);
const edge = new RegExp(
  `^(?:starting|beginning|ending)\\s+(?:with|in)\\s+(${identifier})$`,
  "i",
);
const atom = new RegExp(`^${identifier}$`, "i");

export function readIdentifierRule(
  fragment: string,
): IdentifierRule | undefined {
  const value = fragment.trim().replace(/[.]+$/, "");
  if (
    /^all(?:\s+(?:affected\s+)?(?:lots?|units?|serial(?:\s+numbers?)?))?$/i.test(
      value,
    )
  )
    return { kind: "all" };
  const interval = range.exec(value);
  if (interval) {
    const from = normalizeIdentifier(interval[1]!);
    const to = normalizeIdentifier(interval[2]!);
    if (rangeContains(from, to, from)) return { kind: "range", from, to };
    if (/\s|[–—]/.test(value) || /^\d+-\d+$/.test(value)) return undefined;
  }
  const affix = edge.exec(value);
  if (affix)
    return {
      kind: /^ending/i.test(value) ? "suffix" : "prefix",
      value: normalizeIdentifier(affix[1]!),
    };
  if (!atom.test(value) || !/\d/.test(value)) return undefined;
  return { kind: "list", values: [normalizeIdentifier(value)] };
}

export function readSequentialSerial(text: string): IdentifierRule | undefined {
  const match =
    /^([A-Z0-9][\w.+-]*?)(\d*)(X{1,5})\s*\(\3 represents (\d{1,5}) (?:parts|units) in sequential order from (\d{1,12})\s*-\s*(\d{1,12})\)$/i.exec(
      text,
    );
  if (!match) return;
  const [, prefix, fixed, wildcard, count, first, last] = match;
  if (
    first!.length !== fixed!.length + wildcard!.length ||
    last!.length !== first!.length ||
    !first!.startsWith(fixed!) ||
    !last!.startsWith(fixed!) ||
    Number(last) - Number(first) + 1 !== Number(count)
  )
    return;
  const from = normalizeIdentifier(prefix! + first!);
  const to = normalizeIdentifier(prefix! + last!);
  return rangeContains(from, to, from)
    ? { kind: "range", from, to }
    : undefined;
}
