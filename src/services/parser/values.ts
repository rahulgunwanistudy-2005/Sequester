import type { IdentifierRule, NormalisedDI } from "../../shared/domain";
import { readHibc } from "../gs1/hibc";
import { readDI } from "../gs1/gtin";
import { normalizeIdentifier, readIdentifierRule } from "./identifiers";

export interface Part {
  start: number;
  end: number;
}
export interface Item<T> extends Part {
  value: T;
}
export interface ValueRead<T> {
  items: Item<T>[];
  unread: Part[];
}

const listSeparator = /[;,\r\n|]+|(?<=\s)(?:and|or|&)(?=\s)|\//gi;
const itemCode = /^[A-Z0-9][A-Z0-9._+#-]{0,95}$/i;
const dateShape =
  /(?:\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b)/g;
const prose =
  /^(?:ALL|AND|NO|NONE|TBD|TEST|NA|N\/A|LOT|BATCH|KIT|PACK|REF|SKU|UPN|UDI|GTIN|MODEL|CODE|SERIAL|THRU|THROUGH|TO|UNITS|CURRENT|LABELED|AFFECTED)$/i;
const rangeOperator =
  /\b(?:to|thru|through|till|starting|beginning|ending|between)\b|[–—]|\s-\s/i;

function parts(text: string, separators: RegExp) {
  const result: Part[] = [];
  const parentheses = [...text.matchAll(/\([^()\r\n]{1,96}\)/g)];
  const dates = [...text.matchAll(dateShape)];
  let start = 0;
  let paren = 0;
  let date = 0;
  for (const match of text.matchAll(separators)) {
    while (
      parentheses[paren] &&
      parentheses[paren]!.index + parentheses[paren]![0].length <= match.index
    )
      paren++;
    while (
      dates[date] &&
      dates[date]!.index + dates[date]![0].length <= match.index
    )
      date++;
    if (
      (parentheses[paren] && parentheses[paren]!.index < match.index) ||
      (dates[date] && dates[date]!.index < match.index)
    )
      continue;
    if (match.index > start) result.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  if (start < text.length) result.push({ start, end: text.length });
  return result;
}

export function listRead(
  text: string,
  explicit: boolean,
  role: "lot" | "serial",
): ValueRead<IdentifierRule> {
  const items: Item<IdentifierRule>[] = [];
  const unread: Part[] = [];
  const accept = (start: number, token: string, rangeAllowed: boolean) => {
    if (/^(?:X{4,}|YYMMDD|YYYYMMDD|MMDDYY|DDMMYY)$/i.test(token)) {
      unread.push({ start, end: start + token.length });
      return;
    }
    let value = readIdentifierRule(token);
    // Bare numeric dashes in lot fields are commonly literal label values.
    if (!rangeAllowed && /^\d+-\d+$/.test(token))
      value = { kind: "list", values: [token] };
    if (!value && explicit && /^[A-Z]{2,8}$/.test(token) && !prose.test(token))
      value = { kind: "list", values: [token] };
    if (!value && itemCode.test(token) && /\d/.test(token))
      value = { kind: "list", values: [normalizeIdentifier(token)] };
    if (value) items.push({ start, end: start + token.length, value });
    else unread.push({ start, end: start + token.length });
  };
  for (const part of parts(text, listSeparator)) {
    const raw = text.slice(part.start, part.end);
    const token = raw.trim().replace(/[.:*]+$/, "");
    if (!token) continue;
    const start = part.start + raw.indexOf(token);
    if (rangeOperator.test(token)) {
      accept(start, token, true);
      continue;
    }
    if (/\d+\/\d+|\(.*\)/.test(token)) {
      const head = /^([A-Z0-9._+-]*\d[A-Z0-9._+-]*)\s+(?=\d{1,2}\/)/i.exec(
        token,
      );
      if (head) accept(start, head[1]!, false);
      unread.push({
        start: start + (head?.[0].length ?? 0),
        end: start + token.length,
      });
      continue;
    }
    if (/^[A-Z]+(?:\s+[A-Z]+)+$/.test(token)) {
      unread.push({ start, end: start + token.length });
      continue;
    }
    for (const word of token.matchAll(/\S+/g)) {
      const code = word[0].replace(/[.:*-]+$/, "");
      if (code) accept(start + word.index, code, role === "serial");
    }
  }
  return { items, unread };
}

export function modelRead(
  text: string,
  allowNames: boolean,
): ValueRead<string> {
  const items: Item<string>[] = [];
  const unread: Part[] = [];
  for (const part of parts(text, listSeparator)) {
    const raw = text.slice(part.start, part.end);
    const prefix = /^\s*(?:(?:\(REF\)|REF[:#]?|\d{1,4}[.)])\s+)?/i.exec(raw)![0]
      .length;
    const value = raw
      .slice(prefix)
      .trimEnd()
      .replace(/[.:]+$/, "");
    if (!value || (/^\d+[.)]?$/.test(value) && value.length < 3 && allowNames))
      continue;
    const head = /^[A-Z0-9][A-Z0-9._+#-]{0,95}(?=\s|\(|$)/i.exec(value)?.[0];
    const code = head?.replace(/\.$/, "");
    const name =
      allowNames &&
      /^(?=.{3,48}$)(?=.*\d)[\w+.-]+(?:[ ]+[\w+.-]+){1,4}$/.test(value) &&
      !/\b(?:with|for|per|and|the|item|version|size|intended|units?|length)\b/i.test(
        value,
      );
    if (
      !code ||
      prose.test(code) ||
      (!name &&
        !/\d/.test(code) &&
        !/^(?:[A-Z]{3,12}|[A-Z]{2,12}(?:-[A-Z]{2,12}){1,3})$/.test(value))
    ) {
      unread.push(part);
      continue;
    }
    const full = name ? value : code;
    if (
      items.length &&
      /^\d+(?:\.\d+)?(?:F|FR|GA|CM|MM|ML|MG|GHZ|IN)?$/i.test(code) &&
      !/^\d{3,}$/.test(code)
    )
      continue;
    if (
      /^\d+(?:\.\d+)?(?:F|FR|GA|CM|MM|ML|MG|GHZ|IN)?$/i.test(code) &&
      /^(?:\s+|\.\s+)(?:units?\b|per\b|mm\b|cm\b|pack\b|inch\b|fr\b|ghz\b)/i.test(
        value.slice(code.length),
      )
    )
      continue;
    const start = part.start + prefix;
    items.push({
      start,
      end: start + full.length,
      value: normalizeIdentifier(full),
    });
    const tail = value.slice(full.length).replace(/^\.\s*/, "");
    if (tail.trim() && !/^\s*\([^()]*(?:\))\s*$/.test(tail))
      unread.push({ start: start + full.length, end: part.end });
  }
  return { items, unread };
}

const packaging =
  "(?:\\((?:each|ea|case|cs|unit|pouch|box|carton|master carton|case level|unit level|each level|box level|base package|primary device|unit device id)\\)|(?:each|case|unit|dsp)\\b)";
const diToken = new RegExp(
  `[\\s,.;/:*&]*?(?:or\\s+)?(?:Â¿[\\t ]*)?(?:${packaging}\\s*)?(?:\\(01\\)\\s*|01(?=\\d{14}(?!\\d)))?(\\d{12,14}|\\d{8})(?![\\dA-Z])(?:[\\s,]*${packaging})?`,
  "iy",
);
const hibcToken =
  /[\s,.;/:]*(\+?[A-Z][A-Z0-9]{3}[A-Z0-9]{1,19}[0-9A-Z$.%+-])(?![A-Z0-9])/iy;
export function diRead(text: string): ValueRead<NormalisedDI | string> {
  const items: Item<NormalisedDI | string>[] = [];
  const unread: Part[] = [];
  let index = 0;
  while (index < text.length) {
    diToken.lastIndex = index;
    const found = diToken.exec(text);
    if (found) {
      const digits = found[1]!;
      const offset = index + found[0].indexOf(digits);
      const read = readDI(digits);
      if ("value" in read)
        items.push({
          value: read.value,
          start: offset,
          end: offset + digits.length,
        });
      else unread.push({ start: offset, end: offset + digits.length });
      index = diToken.lastIndex;
      continue;
    }
    hibcToken.lastIndex = index;
    const hibc = hibcToken.exec(text);
    if (!hibc) break;
    const token = hibc[1]!;
    const parsed = readHibc(token);
    const start = index + hibc[0].indexOf(token);
    if (parsed) items.push({ value: parsed, start, end: start + token.length });
    else unread.push({ start, end: start + token.length });
    index = hibcToken.lastIndex;
  }
  if (!/^[\s:;,.*/_=]*$/.test(text.slice(index)))
    unread.push({ start: index, end: text.length });
  return { items, unread };
}
