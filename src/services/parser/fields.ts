import type { SpanRole } from "../../shared/domain";
import { conditionalAll } from "./conditions";

type FieldRole = SpanRole;
export interface Field {
  role: FieldRole;
  start: number;
  end: number;
  text?: string;
  valueEnd?: number;
  marker?: "bare" | "ai" | "lot-date";
}

const model =
  "(?:model(?:\\s*/\\s*(?:catalog|item|build|part|product|REF))?|(?:catalog(?:ue)?|product)\\s*/\\s*model|catalog(?:ue)?|part|material|product|item|kit|package(?:\\s+part)?|pack)";
const number = "(?:numbers?|nos?\\.?|#|p/?n\\b)";
const di =
  "(?:(?:Unique Device Identifiers?(?:\\s*\\(UDI(?:-DI)?\\))?|Primary[- ]DI|UDI\\s*[-/]?\\s*(?:DIs?|GTIN)|UD-DI|UID[-/]DI|UDI|GTIN(?:-14|/DI)?|DI(?=\\s*:))(?![\\w])(?:\\s*(?:codes?|numbers?|nos?\\.))?(?:\\s*\\((?:s|case|each|box|carton|pack(?:age)?|(?:single )?unit)\\)(?=\\s*:))?|\\(01\\))";
const grammar: [FieldRole, RegExp][] = [
  ["restriction", conditionalAll],
  ["restriction", /\b(?:IFU|Cord Revision|Labeling Revision)\s*:\s*/gi],
  ["context", /\ball\s+UDI(?:[-/]DI)?\s+(?:codes?|numbers?)\b/gi],
  [
    "restriction",
    /\b(?:RFID Tags?|Project Numbers?|(?:Work Order|WO)(?: Numbers?| Nos?\.?|\s*#)?)\s*[:#]\s*/gi,
  ],
  [
    "model",
    /\b(?:Mode\s+No\.?|Kit\s+Code|Catalogue?\s+Ref)\s*[:#=]?\s*(?=[A-Z0-9-]{0,48}\d)/gi,
  ],
  ["model", /\bProduct Code\s*\/\s*Part\s*(?:Numbers?|No\.?|#)\s*[:#=]?\s*/gi],
  ["lot", /\blot\s*\/\s*serial\s*(?:number(?:\(s\)|s)?|no\.?)\s*[:#=]?\s*/gi],
  [
    "model",
    new RegExp(
      `\\b(?:(?:[A-Z]+\\s+)?(?:kit|product)\\s+(?:number\\s*/\\s*)?SKU\\b|(?:${model})\\s*(?:${number})(?:\\s*/\\s*UPN)?(?:\\s*\\((?:REF|Kit|SKU|Material|SMN|UPN|Size|USA|US|OUS)\\))?|(?:REF(?:\\s*\\(Material\\))?|SKU|UPN|Catalog|Model)\\s*(?=[:#=])|Model\\s+(?=[A-Z0-9._+-]{1,48}\\b\\d|[A-Z0-9-]{0,48}\\d(?:[,;.]|$))|(?:REF|SKU|UPN)\\s+(?=[A-Z0-9._+/-]{1,96}\\d))\\s*[:#=.]?\\s*`,
      "gi",
    ),
  ],
  [
    "model",
    /\b(?:Product ID|Article(?: Number)?)\s*[:#=]?\s+(?=[A-Z0-9._-]{0,48}\d)/gi,
  ],
  [
    "unparsed",
    /\b(?:Configuration (?:Numbers?|Codes?)|Labeling Versions?)\s*:\s*/gi,
  ],
  [
    "model",
    /\b(?:pump (?:set )?|introducer product |(?:baxter )?product )codes?\s*[:#=]?\s*(?=[A-Z\d-]{1,50}\d)/gi,
  ],
  [
    "di",
    /\b(?:Each|EA|DSP|Case|CS|(?:Single )?Unit|Primary Device|Unit Device ID)\s*:\s*(?=\d{12,14}\b)/gi,
  ],
  [
    "di",
    new RegExp(
      `(?:\\b(?:(?:shelfbox|pouch|case|carton|unit|package|pack|single pod)\\s+)?${di}|\\(01\\))\\s*[:#=-]?\\s*`,
      "gi",
    ),
  ],
  [
    "lot",
    /\bPackaging\s+Batches?\s*:\s*|\b(?:kit\s+)?(?:lot|batch)(?:\s*\/\s*(?:batch|lot))?\s*(?:co(?:c)?des?|numbers?|nos?\.?|#)(?:\s+affected)?\s*[:#=.]?\s*|\b(?:kit\s+)?(?:lots?|batch(?:es)?)\s*[:#=]\s*|\b(?:kit\s+)?(?:lots?|batch(?:es)?)\s+(?=(?=[A-Z0-9._+-]{1,96}\b)(?:[A-Z0-9._+-]{0,95}\d|[A-Z]{2,8}(?=[\s,;.]+|$)))|\(10\)/gi,
  ],
  [
    "serial",
    /\b(?:kit\s+)?serial\s*(?:numbers?|nos?\.?|#)\s*[:#=.]?\s*|\b(?:serials?|system IDs?)\s*[:#=]\s*|\b(?:affected\s+)?(?:S\/?N|serial(?: number)?)\s+ranges?\s*[:#=]\s*|\bS\/?N(?:s)?\s*[:#=]\s*|\(21\)/gi,
  ],
  [
    "manufacture",
    /\b(?:(?:mfg\.?|manufactur(?:e|ing)|production)\s*dates?\s*[:#=-]?|(?:manufactured|produced|manufacturing)\s+(?=from\b|between\b|until\b|on\b|before\b|after\b|since\b|through\b|up\b|\d|[A-Z]{3,9}\s+\d))|\(11\)/gi,
  ],
  [
    "expiry",
    /\b(?:expir(?:ation|y)\s*(?:dates?\s*[:#=-]?|[:#=]\s*)|expires?\b\s*[:#=-]?|exp(?:\.\s*[:#=-]?|\s*[:#=]|\s+(?=\d))\s*)|\(17\)/gi,
  ],
  [
    "distribution",
    /\b(?:distributed|shipped)\s+(?=from\b|between\b|on\b|before\b|after\b|since\b|through\b|beginning\b|\d)/gi,
  ],
  [
    "all",
    /\ball\s+(?:(?:affected|current|manufacturing|product|currently active and in use)\s+)?(?:lots?(?:\s*\/\s*serial\s+numbers?|\s+(?:numbers?|codes?))?|batches?(?:\s+numbers?)?|serials?(?:\s+numbers?)?|units?|products?|codes?)(?:\s+(?:affected|in (?:the )?field))?\b/gi,
  ],
  ["software", /(?:^version\s+(?=v?\.?\d)|\bDevice Versions?\s*:\s*)/gi],
  [
    "software",
    /\b(?:software|firmware)\s+(?:version(?:s)?(?:\s+numbers?)?|revision(?:s)?|releases?|build)\s*[:#=]?\s*/gi,
  ],
  [
    "context",
    /\b(?:Description\s*\/\s*REF\s*:|UDI\s*[-/]\s*PI\s*:\s*(?=\(\d{2}\))|Lot Code\s*:\s*(?=(?:model|catalog|UDI|GTIN|lot\s*(?:number|\/)|all)\b)|(?:recalled supplier (?:component|lot(?: number)?)\s*\(in kit\)|recalled sodium chloride ampule lot)\s*:\s*|Product Description\s*:\s*|Component\s*:\s*|Generic Name\s*:\s*|Brand Name\s*:\s*|Product Name\s*:\s*|Trade Name\s*:\s*)/gi,
  ],
  [
    "context",
    /\b(?:Component,\s+no UDI held by\b|No\s+UDI(?:-DI)?\b|UDI(?:-DI)?\s+(?:was\s+)?not applicable at (?:the )?time of manufacture\b)/gi,
  ],
];

const bareDi = new RegExp(
  `(?:^|[\\s;,])((?:\\d{1,5}(?:\\)\\s*|\\.\\s+))?([A-Z0-9][A-Z0-9._+-]{0,63}))\\s*[,;:]?\\s+(?=\\b${di}|no\\s+UDI\\b|\\(01\\))`,
  "gim",
);
const expiryLot =
  /\b([A-Z0-9][A-Z0-9._+-]{1,47}?)\s*[:-]\s*(?=expir(?:ation|y) date)/gi;
const bareLot =
  /(?:^|[;\s)])\s{0,32}([A-Z][A-Z0-9._+-]*\d[A-Z0-9._+-]*?)\s*-\s*(?=Lot\s*(?:[:#]|Number))/gim;

export const foldDescription = (value: string) =>
  " " +
  value
    .toUpperCase()
    .replace(/[^A-Z0-9+._/-]+/g, " ")
    .trim() +
  " ";
const safeTitle = /^[A-Z][A-Z0-9 '\t/-]{3,105}$/i;
const scopeWords =
  /\b(?:only|until|if|except|lot|batch|serial|manufactur(?:e|ed)|with|without|all|before|after|expiration|distributed|versions?)\b/i;

export function titleBeforeCode(
  raw: string,
  code: string,
  description: string,
) {
  const phrase = /(?:^|[;!]\s*|\s{2,})([A-Z][A-Z0-9 '\t/-]{3,80}?)\s*$/i.exec(
    raw,
  );
  if (!phrase || scopeWords.test(phrase[1]!)) return;
  const title = phrase[1]!;
  if (
    description.includes(foldDescription(title + " " + code)) ||
    description.includes(foldDescription(code + " " + title))
  ) {
    return phrase.index + phrase[0].indexOf(title);
  }
}

export function fields(
  text: string,
  inProduct: boolean,
  description = "",
): Field[] {
  const parentheses = [...text.matchAll(/\((?!\d{2}\))[^()\r\n]{1,96}\)/g)];
  const possible = grammar.flatMap(([role, pattern]) =>
    Array.from(text.matchAll(pattern), (match): Field => ({
      role,
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
      ...(match[0].trim().startsWith("(") ? { marker: "ai" } : {}),
    })),
  );
  if (!inProduct) {
    const candidates: Field[] = [];
    for (const anchor of possible) {
      if (anchor.role !== "di" || !description || anchor.marker === "ai")
        continue;
      const from = Math.max(0, anchor.start - 114);
      const prefix = text.slice(from, anchor.start);
      for (const found of prefix.matchAll(/\b[A-Z0-9][A-Z0-9._+-]{3,48}\b/g)) {
        const code = found[0];
        if (!/[A-Z]/.test(code) || !/\d/.test(code)) continue;
        const title = prefix.slice(found.index + code.length).trim();
        if (
          !safeTitle.test(title) ||
          scopeWords.test(title) ||
          !description.includes(foldDescription(code + " " + title))
        )
          continue;
        const start = from + found.index;
        candidates.push({
          role: "model",
          start,
          end: start,
          marker: "bare",
          valueEnd: start + code.length,
        });
        break;
      }
    }
    for (const candidate of candidates) possible.push(candidate);
    for (const match of text.matchAll(bareDi)) {
      const code = match[2]!;
      if (
        !/\d/.test(code) ||
        /^\d{8,14}$/.test(code) ||
        /^(?:V?\d+(?:\.\d+)+|\d+(?:ST|ND|RD|TH))$/i.test(code)
      )
        continue;
      const start = match.index + match[0].indexOf(match[1]!);
      const offset = start + match[1]!.lastIndexOf(code);
      // A bare token can open a new row only when it is a distinct catalogue-shaped value.
      // A preceding packaging note such as `UDI-DI (Case):` still belongs to that label.
      const before = text
        .slice(Math.max(0, start - 60), start)
        .replace(/\s*\([^()]{1,24}\)(?=\s*[:#=.]?\s*$)/, "");
      if (
        /\b(?:UDI(?:[-/]DI)?|GTIN|SKU|UPN|REF|NO|NUMBER|CODE|LOT|SERIAL)\s*[:#=.]?\s*$/i.test(
          before,
        ) ||
        (/^\d+$/.test(code) &&
          !/\d+[.)]/.test(match[1]!.slice(0, -code.length)))
      )
        continue;
      possible.push({
        role: "model",
        start: offset,
        end: offset,
        marker: "bare",
      });
    }
    for (const match of text.matchAll(expiryLot)) {
      const start = match.index;
      possible.push({ role: "lot", start, end: start, marker: "lot-date" });
    }
    for (const match of text.matchAll(bareLot)) {
      const start = match.index + match[0].indexOf(match[1]!);
      possible.push({ role: "model", start, end: start, marker: "bare" });
    }
  }
  possible.sort((a, b) => a.start - b.start || b.end - a.end);
  const accepted: Field[] = [];
  let end = -1;
  let index = 0;
  for (const field of possible) {
    while (
      parentheses[index] &&
      parentheses[index]!.index + parentheses[index]![0].length <= field.start
    )
      index++;
    if (parentheses[index] && parentheses[index]!.index < field.start) continue;
    const previous = accepted.at(-1);
    if (
      previous?.role === "manufacture" &&
      field.role === "lot" &&
      /\b(?:through|to)\s*$/i.test(
        text.slice(Math.max(previous.end, field.start - 12), field.start),
      ) &&
      /^lot\s+[\w.-]{1,48}\s+on\b/i.test(
        text.slice(field.start, field.start + 65),
      )
    )
      continue;
    if (
      field.start < end ||
      (field.start === previous?.start && field.role === previous?.role) ||
      (field.marker === "bare" &&
        accepted.at(-1)?.end === field.start &&
        accepted.at(-1)?.role === "model")
    )
      continue;
    accepted.push(field);
    end = field.end;
  }
  return accepted;
}

export function trimField(text: string) {
  const match = /^[\s:;,.=*/_-]*/.exec(text)!;
  const start = match[0].length;
  const value = text.slice(start).replace(/[\s:;,.=*/_]+$/, "");
  return { value, start };
}

export const unavailable =
  /^(?:none(?: assigned)?|not (?:applicable|available|assigned)|n\/?a|no UDI(?:-DI)?|no (?:lot|serial) numbers?(?: assigned)?)$/i;
export const qualifier =
  /\b(?:except|exclud(?:e|ed|ing)|only (?:when|if)|in combination|and only|respectively|provided that|prior to correction)\b/i;
