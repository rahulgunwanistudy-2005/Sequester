import type { DateRange } from "../../shared/domain";

const months = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const monthNames =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const year = "(?:19|20|21)\\d{2}";
const part = `(?:${year}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}/\\d{1,2}/(?:${year}|\\d{2})|\\d{1,2}[ -]?${monthNames}[ -]?${year}|${monthNames}\\s+(?:\\d{1,2},?\\s+)?${year}|\\d{1,2}/${year})`;
const interval = new RegExp(
  `^(?:from\\s+|between\\s+(?:the\\s+dates?\\s+of\\s+)?)?(${part})\\s*,?\\s*(?:through|thru|to|and|[–—-])\\s*(${part})(?![\\d/])`,
  "i",
);
const single = new RegExp(`^(${part})(?![\\d/])`, "i");
const limit = new RegExp(
  `^(on or before|through|thru|up to and including|prior to|before|on or after|since|after|beginning on|from)\\s+(${part})(?![\\d/])`,
  "i",
);
const onwards = new RegExp(
  `^(${part})\\s+(?:onwards?|and (?:later|after)|and newer)\\b`,
  "i",
);

function iso(year: number, month: number, day?: number, end = false) {
  if (!(year >= 1900 && year <= 2199 && month >= 1 && month <= 12)) return;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const date = day ?? (end ? last : 1);
  if (date >= 1 && date <= last)
    return new Date(Date.UTC(year, month - 1, date)).toISOString().slice(0, 10);
}

function readDate(input: string, end = false): string | undefined {
  const yearFirst = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(input);
  const slash = /^(\d{1,2})\/(?:(\d{1,2})\/)?(\d{2}|\d{4})$/.exec(input);
  const text =
    /^(?:(\d{1,2})[ -]?)?([a-z]+)[ -]?(?:(\d{1,2}),?\s+)?(\d{4})$/i.exec(input);
  const yearText = yearFirst?.[1] ?? slash?.[3] ?? text?.[4];
  const y = yearText?.length === 2 ? 2000 + Number(yearText) : Number(yearText);
  const month = Number(
    yearFirst?.[2] ??
      slash?.[1] ??
      months.indexOf(text?.[2]?.slice(0, 3).toLowerCase() ?? "") + 1,
  );
  const day = yearFirst?.[3] ?? slash?.[2] ?? text?.[1] ?? text?.[3];
  return iso(y, month, day === undefined ? undefined : Number(day), end);
}

function shift(value: string, days: number) {
  return new Date(Date.parse(value) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

type Reading = { value: DateRange; index: number; length: number };
const reading = (value: DateRange, match: RegExpExecArray): Reading => ({
  value,
  index: match.index,
  length: match[0].length,
});

export function readDateRange(text: string): Reading | undefined {
  const parsed = interval.exec(text);
  if (!parsed) return;
  const from = readDate(parsed[1]!);
  const to = readDate(parsed[2]!, true);
  if (from && to && from <= to) return reading({ from, to }, parsed);
}

export function readDateScope(text: string, ai = false): Reading | undefined {
  const offset = /^\s*[-:]*\s*/.exec(text)![0].length;
  const value = text.slice(offset);
  const adjust = (result: Reading) => ({
    ...result,
    index: result.index + offset,
  });
  if (ai) {
    const gs1 = /^(\d{2})(\d{2})(\d{2})(?!\d)/.exec(value);
    if (!gs1) return;
    // FDA notices use GS1 dates in YYMMDD. Day 00 denotes the last day of the month.
    const date = iso(
      2000 + Number(gs1[1]),
      Number(gs1[2]),
      Number(gs1[3]) || undefined,
      true,
    );
    return date ? adjust(reading({ from: date, to: date }, gs1)) : undefined;
  }
  const range = readDateRange(value);
  if (range) return adjust(range);
  const open = limit.exec(value);
  if (open) {
    const rule = open[1]!.toLowerCase();
    if (
      rule === "from" &&
      /^\s*,?\s*(?:through|thru|to|and)\b/i.test(value.slice(open[0].length))
    )
      return;
    const starts = [
      "on or after",
      "since",
      "after",
      "beginning on",
      "from",
    ].includes(rule);
    const day = readDate(
      open[2]!,
      starts ? rule === "after" : !["prior to", "before"].includes(rule),
    );
    if (!day) return;
    const date =
      rule === "after"
        ? shift(day, 1)
        : /^(?:prior to|before)$/.test(rule)
          ? shift(day, -1)
          : day;
    return adjust(
      reading(starts ? { from: date, to: "" } : { from: "", to: date }, open),
    );
  }
  const later = onwards.exec(value);
  if (later) {
    const from = readDate(later[1]!);
    return from ? adjust(reading({ from, to: "" }, later)) : undefined;
  }
  const only = single.exec(value);
  if (!only) return;
  const from = readDate(only[1]!);
  const to = readDate(only[1]!, true);
  return from && to ? adjust(reading({ from, to }, only)) : undefined;
}
