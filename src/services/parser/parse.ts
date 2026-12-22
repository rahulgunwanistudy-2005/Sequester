import type {
  CodeSpec,
  DateRange,
  IdentifierRule,
  Recall,
  RecallScope,
  Source,
  Span,
  SpanRole,
} from "../../shared/domain";
import { marketLots, readAllRestriction, readNumericBound } from "./conditions";
import { readDateScope } from "./dates";
import {
  fields,
  foldDescription,
  titleBeforeCode,
  qualifier,
  trimField,
  unavailable,
  type Field,
} from "./fields";
import { modelKey, readSequentialSerial } from "./identifiers";
import { diRead, listRead, modelRead, type Part } from "./values";

export const parserVersion = 5;
type Notice = Pick<Recall, "product" | "code" | "moreCode">;
type Add = (start: number, end: number, role: SpanRole, label: string) => void;
const shellWords =
  /^(?:(?:and\s+)?(?:\(\d{1,5}\)|\d{1,5}[.)])\s*)?(?:identification|affected products?(?: (?:and|with) codes?)?|codes?|code information|lots?|serials?|product identification|lot code|lot number|product number[; ,]+udi[- /]di code)?$/i;
function stripRowNumber(raw: string) {
  const text = raw.trimEnd();
  const suffix = /(?:\(\d{1,5}\)|\d{1,5}[.)])$/.exec(text);
  if (!suffix || suffix.index === 0) return raw;
  const before = text.slice(0, suffix.index).replace(/\band\s+$/i, "");
  return /(?:[.;:,]\s*|\s{2,})$/.test(before) ||
    (suffix[0].endsWith(")") && /\s$/.test(before))
    ? before
    : raw;
}
const scopeLabels = {
  manufacture: "Manufacture dates",
  expiry: "Expiry dates",
  distribution: "Distribution dates",
} as const;

const blank = (): RecallScope => ({
  models: [],
  udiDIs: [],
  lots: [],
  serials: [],
  allUnits: false,
});
const hasIdentity = (scope: RecallScope) =>
  !!(scope.models.length || scope.udiDIs.length || scope.hibcDIs?.length);
const hasScope = (scope: RecallScope) =>
  !!(
    scope.lots.length ||
    scope.serials.length ||
    scope.allUnits ||
    scope.manufactureDates?.length ||
    scope.expiryDates?.length ||
    scope.distributionDates?.length ||
    scope.software?.length ||
    scope.restrictions?.length
  );
const uniqueDates = (dates: DateRange[]) => [
  ...new Map(dates.map((date) => [date.from + "/" + date.to, date])).values(),
];

function mergeRules(rules: IdentifierRule[]) {
  const values = new Set<string>();
  const unique = new Map<string, IdentifierRule>();
  for (const rule of rules) {
    if (rule.kind === "list")
      for (const value of rule.values) values.add(value);
    else unique.set(JSON.stringify(rule), rule);
  }
  const result = [...unique.values()];
  if (values.size) result.unshift({ kind: "list", values: [...values] });
  return result;
}

function compact(scope: RecallScope): RecallScope {
  return {
    ...scope,
    models: [...new Set(scope.models)],
    udiDIs: [...new Map(scope.udiDIs.map((di) => [di.gtin, di])).values()],
    ...(scope.hibcDIs ? { hibcDIs: [...new Set(scope.hibcDIs)] } : {}),
    lots: mergeRules(scope.lots),
    serials: mergeRules(scope.serials),
    ...(scope.manufactureDates
      ? { manufactureDates: uniqueDates(scope.manufactureDates) }
      : {}),
    ...(scope.expiryDates
      ? { expiryDates: uniqueDates(scope.expiryDates) }
      : {}),
  };
}

function coalesce(scopes: RecallScope[]) {
  const grouped = new Map<string, RecallScope>();
  for (const input of scopes) {
    const row = compact(input);
    // Keep paired lot/serial/date/UDI conditions intact. Merge only one rule dimension per key.
    const { lots, serials, ...identity } = row;
    const varying = lots.length ? "lots" : "serials";
    const fixed = varying === "lots" ? serials : lots;
    const key = JSON.stringify([identity, varying, fixed]);
    const previous = grouped.get(key);
    if (previous) {
      for (const rule of row[varying]) previous[varying].push(rule);
    } else grouped.set(key, row);
  }
  return [...grouped.values()].map(compact);
}

function blankParts(text: string, parts: Part[]) {
  const result = [];
  let at = 0;
  for (const part of parts) {
    result.push(text.slice(at, part.start), " ".repeat(part.end - part.start));
    at = part.end;
  }
  result.push(text.slice(at));
  return result.join("");
}

function readDatedLotCutoff(text: string) {
  const found =
    /^from\s+(.+?),?\s+(?:through|to)\s+lot\s+([A-Z0-9.-]+)\s+on\s+(.+)$/i.exec(
      text,
    );
  if (!found) return;
  const from = readDateScope(found[1]!);
  const to = readDateScope(found[3]!);
  if (
    !from ||
    !to ||
    from.length !== found[1]!.length ||
    to.length !== found[3]!.length ||
    from.value.from > to.value.to
  )
    return;
  return {
    dates: { from: from.value.from, to: to.value.to },
    wording: "Through lot " + found[2] + " on " + to.value.to,
  };
}

function interpret(
  scope: RecallScope,
  field: Field,
  raw: string,
  offset: number,
  emit: Add,
  product: boolean,
) {
  const { role, marker } = field;
  const unknown = (part: Part) => {
    const text = trimField(raw.slice(part.start, part.end)).value;
    if (text && !unavailable.test(text) && !shellWords.test(text)) {
      emit(
        offset + part.start,
        offset + part.end,
        "unparsed",
        "Review original wording",
      );
    }
  };
  const full = { start: 0, end: raw.length };
  if (product && !["model", "di", "software", "unparsed"].includes(role))
    return;
  if (role === "unparsed") {
    emit(
      field.start,
      offset + raw.length,
      role,
      "Confirm this additional restriction",
    );
    return;
  }
  const { value, start } = trimField(raw);
  if (role === "context") {
    if (!product && value)
      emit(
        field.start,
        offset + raw.length,
        role,
        "Product or component context",
      );
    return;
  }
  if (role === "restriction" || role === "all") {
    const restriction = readAllRestriction((field.text ?? "") + raw);
    if (restriction) {
      (scope.restrictions ??= []).push(restriction);
      emit(
        field.start,
        offset + raw.length,
        "restriction",
        "Eligibility condition",
      );
      return;
    }
    if (role === "restriction") {
      if (
        /^(?:IFU|(?:Cord|Labeling) Revision)\s*:/i.test(field.text ?? "") &&
        /^(?:[A-Z0-9][A-Z0-9.-]{0,46}\s+)?rev\.?\s+[A-Z0-9.-]{1,12}$/i.test(
          value,
        )
      ) {
        (scope.restrictions ??= []).push({
          kind: "labeling",
          wording: (field.text ?? "").trim() + " " + value,
        });
        emit(
          field.start,
          offset + raw.length,
          "restriction",
          "Labeling or drawing revision",
        );
        return;
      }
      if (
        /^(?:RFID Tags?|Project Numbers?|(?:Work Order|WO))\b/i.test(
          field.text ?? "",
        ) &&
        /^[A-Z0-9_.+-]+(?:[ ,;\r\n]+[A-Z0-9_.+-]+)*[ ,;]*$/i.test(value)
      ) {
        (scope.restrictions ??= []).push({
          kind: "inventory-identifier",
          wording: (field.text ?? "").trim() + " " + value,
        });
        emit(
          field.start,
          offset + raw.length,
          "restriction",
          "Additional equipment identifiers",
        );
        return;
      }
      emit(
        field.start,
        offset + raw.length,
        "unparsed",
        "Review the eligibility condition",
      );
      return;
    }
    const bound = readNumericBound(trimField((field.text ?? "") + raw).value);
    const axis = /\bserials?\b/i.test(field.text ?? "")
      ? "serials"
      : /\b(?:lots?|batch(?:es)?)\b/i.test(field.text ?? "")
        ? "lots"
        : undefined;
    if (bound && axis) {
      scope[axis].push(bound);
      emit(
        field.start,
        offset + raw.length,
        axis === "lots" ? "lot" : "serial",
        "Numeric upper or lower bound",
      );
      return;
    }
    if (!value || /^distributed$/i.test(value)) {
      scope.allUnits = true;
      emit(field.start, field.end, role, "All units");
    } else
      emit(
        field.start,
        offset + raw.length,
        "unparsed",
        "Review the qualification on all units",
      );
    return;
  }
  if (!value || unavailable.test(value)) return;
  if (qualifier.test(value)) {
    unknown(full);
    return;
  }
  if (role === "manufacture" || role === "expiry" || role === "distribution") {
    const datedLot =
      role === "manufacture" ? readDatedLotCutoff(value) : undefined;
    if (datedLot) {
      (scope.manufactureDates ??= []).push(datedLot.dates);
      (scope.restrictions ??= []).push({
        kind: "batch-cutoff",
        wording: datedLot.wording,
      });
      emit(
        offset + start,
        offset + start + value.length,
        "restriction",
        "Manufacture dates and final lot",
      );
      return;
    }
    const cutoff = role === "manufacture" && /^until\s+/i.test(value);
    const parsed = readDateScope(
      cutoff ? "thru " + value.slice(6) : value,
      marker === "ai",
    );
    if (parsed && cutoff) {
      parsed.length += 1;
      (scope.restrictions ??= []).push({
        kind: "batch-cutoff",
        wording: (field.text ?? "").trim() + " " + value,
      });
    }
    if (!parsed) {
      unknown(full);
      return;
    }
    const key =
      role === "manufacture"
        ? "manufactureDates"
        : role === "expiry"
          ? "expiryDates"
          : "distributionDates";
    (scope[key] ??= []).push(parsed.value);
    const at = start + parsed.index;
    emit(offset + at, offset + at + parsed.length, role, scopeLabels[role]);
    const tail = value.slice(parsed.index + parsed.length);
    // `manufactured from A to B: LOTID` explicitly narrows the date cohort.
    if (
      role === "manufacture" &&
      /^\s*:\s*[A-Z0-9._-]{4,48}(?:[ ,;]+[A-Z0-9._-]{4,48})*\s*$/.test(tail)
    ) {
      const tailStart = offset + at + parsed.length;
      const result = listRead(tail.replace(":", " "), false, "lot");
      for (const item of result.items) {
        scope.lots.push(item.value);
        emit(
          tailStart + item.start,
          tailStart + item.end,
          "lot",
          "Lot in manufacture interval",
        );
      }
      for (const part of result.unread)
        unknown({
          start: at + parsed.length + part.start,
          end: at + parsed.length + part.end,
        });
    } else if (role === "expiry" && /^[,;]/.test(tail)) {
      const more = tail.slice(1);
      const second = readDateScope(more);
      if (
        second &&
        !trimField(more.slice(second.index + second.length)).value
      ) {
        scope.expiryDates!.push(second.value);
        emit(
          offset + at + parsed.length + 1 + second.index,
          offset + at + parsed.length + 1 + second.index + second.length,
          "expiry",
          "Another listed expiry date",
        );
      } else unknown({ start: at + parsed.length, end: raw.length });
    } else unknown({ start: at + parsed.length, end: raw.length });
    return;
  }
  if (role === "software") {
    if (
      /^(?:(?:all )?(?:versions?|revisions?|releases?)\s+)?[A-Z]*\.?\d[\w.-]*(?:(?:\s*(?:,|–|-|through|thru|to|and|or)\s*|\s+)[A-Z]*\.?\d[\w.-]*)*(?:\s+(?:or earlier|or later|and earlier|and later|and prior|and below|and above))?(?:\s*\([\w. -]{1,48}\))?$/i.test(
        value,
      )
    ) {
      (scope.software ??= []).push(value);
      emit(
        offset + start,
        offset + start + value.length,
        role,
        "Software restriction",
      );
    } else unknown(full);
    return;
  }
  const valueOffset = offset + start;
  if (role === "model") {
    const result = modelRead(
      value,
      !marker && /^(?:[A-Z\d]+ )+[A-Z0-9]+$/i.test(value),
    );
    for (const item of result.items) {
      scope.models.push(item.value);
      emit(
        valueOffset + item.start,
        valueOffset + item.end,
        role,
        "Model / catalog",
      );
    }
    const market = /\((US|USA|OUS)\)\s*[:.]?\s*$/i.exec(field.text ?? "");
    if (market && result.items.length) {
      (scope.restrictions ??= []).push({ kind: "market", wording: market[1]! });
      emit(
        field.start + market.index,
        field.end,
        "restriction",
        "Market for this model",
      );
    }
    if (!product)
      for (const part of result.unread)
        unknown({ start: start + part.start, end: start + part.end });
    return;
  }
  if (role === "di") {
    const result = diRead(value);
    for (const item of result.items) {
      if (typeof item.value === "string") {
        (scope.hibcDIs ??= []).push(item.value);
        emit(
          valueOffset + item.start,
          valueOffset + item.end,
          role,
          "HIBC device identifier",
        );
      } else {
        scope.udiDIs.push(item.value);
        emit(
          valueOffset + item.start,
          valueOffset + item.end,
          role,
          item.value.indicator === "0"
            ? "UDI-DI"
            : "UDI-DI · packaging indicator " + item.value.indicator,
        );
      }
    }
    for (const part of result.unread) {
      // Prose after a valid DI in the product description is descriptive.
      if (
        !product ||
        !result.items.length ||
        /^\s*[\d(]/.test(value.slice(part.start))
      )
        unknown({ start: start + part.start, end: start + part.end });
    }
    return;
  }
  if (/^lot\s*\/\s*serial\b/i.test(field.text ?? "")) {
    (scope.restrictions ??= []).push({
      kind: "inventory-identifier",
      wording: field.text!.trim() + " " + value,
    });
    emit(
      field.start,
      offset + start + value.length,
      "restriction",
      "Lot or serial identifier",
    );
    return;
  }
  const bound =
    readNumericBound(value) ??
    (role === "serial" ? readSequentialSerial(value) : undefined);
  if (bound) {
    (role === "lot" ? scope.lots : scope.serials).push(bound);
    emit(
      valueOffset,
      valueOffset + value.length,
      role,
      bound.kind === "bound"
        ? "Numeric upper or lower bound"
        : "Sequential serial range",
    );
    return;
  }
  const restrictions = role === "lot" ? marketLots(value) : [];
  const content = restrictions.length ? blankParts(value, restrictions) : value;
  for (const item of restrictions) {
    (scope.restrictions ??= []).push(item.value);
    emit(
      valueOffset + item.start,
      valueOffset + item.end,
      "restriction",
      "Market restriction for " + item.value.lot,
    );
  }
  if (role === "lot" && /^Packaging Batches?\s*:/i.test(field.text ?? "")) {
    (scope.restrictions ??= []).push({
      kind: "inventory-identifier",
      wording: "Compare packaging batch on label",
    });
    emit(field.start, field.end, "restriction", "Packaging batches");
  }
  const result = listRead(content, true, role);
  // Keep the Reading compact for notices with thousands of serials.
  const label = role === "lot" ? "Lot" : "Serial";
  if (result.items.length > 40) {
    // Long lists keep one bounding span. Separate review spans preserve exceptions.
    emit(
      valueOffset + result.items[0]!.start,
      valueOffset + result.items.at(-1)!.end,
      role,
      label + " list · " + result.items.length,
    );
  }
  for (const item of result.items) {
    (role === "lot" ? scope.lots : scope.serials).push(item.value);
    if (result.items.length <= 40)
      emit(
        valueOffset + item.start,
        valueOffset + item.end,
        role,
        label + " " + item.value.kind,
      );
  }
  for (const part of result.unread)
    unknown({ start: start + part.start, end: start + part.end });
}

function scan(
  text: string,
  emit: Add,
  product = false,
  description = "",
  models: ReadonlySet<string> = new Set(),
): RecallScope[] {
  description = description ? foldDescription(description) : "";
  const pairs =
    /\bserial(?: numbers?| nos?\.?)\s*\/\s*(?:software|firmware)\s*:\s*/i.exec(
      text,
    );
  if (pairs && !product)
    return readSerialVersions(text, pairs.index, pairs[0].length, emit);
  const header =
    /^(?:(Software Version\s*:\s*[A-Z]*\d[\w.-]{1,24})[;,\s]+)?(?:REF(?:\(Material\))?|(?:Product\/)?Catalog(?: Number)?|Model(?: Number)?|Parts?)\s*[-/]\s*U[DF]I[-/ ]?DI(?:\(GTIN\)|\s+Box:Unit)?\s*\/\s*(Lot(?:\((?:Batch|Expiration(?: Date)?)\))?|Serial Numbers?|Software Versions?)(\s*\/\s*Expiration(?: Date)?)?\s*:\s*/i.exec(
      text,
    );
  if (header && !product) {
    const rows = readTable(
      text,
      header[0].length,
      emit,
      /^serial/i.test(header[2]!)
        ? "serial"
        : /^software/i.test(header[2]!)
          ? "software"
          : "lot",
      !!header[3],
    );
    if (header[1]) {
      const software = header[1].split(":")[1]!.trim();
      const at = header[1].indexOf(software, header[1].indexOf(":"));
      emit(
        at,
        at + software.length,
        "software",
        "Software restriction for this table",
      );
      for (const row of rows) row.software = [software];
    }
    return rows;
  }
  if (!product) {
    const allDiRows = readAllDiRows(text, emit);
    if (allDiRows) return allDiRows;
    const grouped = readGroupedModels(text, emit);
    if (grouped) return grouped;
  }
  const tokens = fields(text, product, description);

  const scopes: RecallScope[] = [];
  let current = blank();
  let sharedSoftware: string[] | undefined;
  const leadEnd = tokens[0]?.start ?? text.length;
  const head = text.slice(0, leadEnd);
  const firstBare =
    tokens[0]?.marker === "bare"
      ? /^\S+/.exec(text.slice(leadEnd))?.[0]
      : undefined;
  const leadTitle =
    firstBare && description
      ? titleBeforeCode(head, firstBare, description)
      : undefined;
  if (leadTitle !== undefined)
    emit(leadTitle, leadEnd, "context", "Corroborated product description");
  const leading = trimField(head.slice(0, leadTitle ?? head.length)).value;
  if (
    !product &&
    leading &&
    !/^\d{1,5}[.)]?$/.test(leading) &&
    !shellWords.test(leading) &&
    !unavailable.test(leading)
  )
    emit(0, leadTitle ?? leadEnd, "unparsed", "Review original wording");

  for (const [index, field] of tokens.entries()) {
    const next = tokens[index + 1];
    const limit = next?.start ?? text.length;
    let raw = text.slice(field.end, field.valueEnd ?? limit);
    if (field.valueEnd !== undefined)
      emit(
        field.valueEnd,
        limit,
        "context",
        "Corroborated product description",
      );
    if (next?.marker === "bare" && description) {
      const code = /^\S+/
        .exec(text.slice(next.start, next.start + 97))?.[0]
        ?.replace(/[,:;]$/, "");
      const title = code ? titleBeforeCode(raw, code, description) : undefined;
      if (title !== undefined) {
        emit(
          field.end + title,
          limit,
          "context",
          "Corroborated product description",
        );
        raw = raw.slice(0, title);
      }
    }
    if (next?.role === "expiry" && /-$/.test(raw.trimEnd()))
      raw = raw.trimEnd().slice(0, -1);
    if (
      field.marker === "lot-date" &&
      current.expiryDates?.length &&
      !product
    ) {
      scopes.push(current);
      current = {
        ...blank(),
        models: [...current.models],
        udiDIs: [...current.udiDIs],
        hibcDIs: current.hibcDIs,
      };
    }
    if (next && ["model", "di"].includes(next.role) && !product) {
      raw = stripRowNumber(raw);
    }
    // Some records put the product model before the actual DI in a UDI field.
    // Accept the prefix only when the product description identifies it as a model.
    if (
      field.role === "di" &&
      !product &&
      models.size &&
      !hasScope(current) &&
      !current.udiDIs.length &&
      !current.hibcDIs?.length
    ) {
      const alias =
        /^\s*([A-Z0-9][\w.+-]{1,48}?)\s*[-:]\s*(\d{12,14})[.,;\s]*$/i.exec(raw);
      if (alias && models.has(modelKey(alias[1]!))) {
        const at = field.end + raw.indexOf(alias[1]!);
        const diAt = field.end + raw.lastIndexOf(alias[2]!);
        interpret(
          current,
          { role: "model", start: at, end: at },
          alias[1]!,
          at,
          emit,
          false,
        );
        interpret(current, field, alias[2]!, diAt, emit, false);
        continue;
      }
    }
    if (
      !hasIdentity(current) &&
      !scopes.length &&
      ["model", "di"].includes(field.role)
    )
      sharedSoftware ??= current.software;
    if (field.role === "di" && /^\s*\(Kit Lot Numbers?\)/i.test(raw)) {
      const parsed = readDiLotPairs(current, raw, field.end, emit);
      if (parsed) {
        scopes.push(...parsed);
        current = blank();
        continue;
      }
    }
    if (
      field.role === "all" &&
      next &&
      ["manufacture", "expiry", "distribution"].includes(next.role) &&
      /^(?:with an?)?$/i.test(trimField(raw).value)
    )
      continue;
    if (
      field.role === "lot" &&
      next?.role === "model" &&
      next.marker === "bare" &&
      trimField(raw).value.endsWith(")")
    ) {
      const pairs = lotPairs(current, raw, field.end, emit);
      if (pairs) {
        scopes.push(...pairs);
        current = blank();
        continue;
      }
    }
    if (field.role === "lot" && /\([^()]*\d+\/\d+\/\d+[^()]*\)/.test(raw)) {
      const pairs = lotPairs(current, raw, field.end, emit);
      if (pairs) {
        scopes.push(...pairs);
        current = blank();
        continue;
      }
    }
    if (field.role === "serial" && !product) {
      const pairs = readSerialLots(current, raw, field.end, emit);
      if (pairs) {
        scopes.push(...pairs);
        current = blank();
        continue;
      }
    }
    const split =
      !product &&
      hasScope(current) &&
      hasIdentity(current) &&
      (field.role === "model" ||
        (field.role === "di" &&
          (current.udiDIs.length || current.hibcDIs?.length) &&
          !current.allUnits));
    if (split) {
      scopes.push(current);
      current = blank();
    }
    interpret(current, field, raw, field.end, emit, product);
  }
  if (hasIdentity(current) || hasScope(current)) scopes.push(current);
  if (sharedSoftware) {
    for (const scope of scopes)
      scope.software = [
        ...new Set([...sharedSoftware, ...(scope.software ?? [])]),
      ];
  }
  if (
    scopes.length > 1 &&
    scopes[0]?.allUnits &&
    scopes.every(
      (scope) =>
        !scope.lots.length &&
        !scope.serials.length &&
        !scope.manufactureDates?.length &&
        !scope.expiryDates?.length &&
        !scope.distributionDates?.length &&
        !scope.software?.length &&
        !scope.restrictions?.length,
    )
  ) {
    for (const scope of scopes) scope.allUnits = true;
  }
  return scopes;
}

// `Model Number (Serial Numbers): A1(100, 101), B2(200)` keeps each list with its model.
function readGroupedModels(text: string, emit: Add): RecallScope[] | undefined {
  const head =
    /^\s*(?:Model|Catalogue?|REF|Part|Product|Item)(?:\s+(?:Numbers?|Nos?\.?|#))?\s*\(\s*(Serial|Lot)(?:\s+(?:Numbers?|Nos?\.?|#))?\s*\)\s*:\s*/i.exec(
      text,
    );
  if (!head) return;
  const start = head[0].length;
  const raw = text.slice(start);
  const rows = [
    ...raw.matchAll(/\s*([A-Z0-9][\w.+-]{1,63})\s*\(([^()]+)\)[\s,;.]*/dgiy),
  ];
  const last = rows.at(-1);
  if (!last || last.index + last[0].length !== raw.length) return;
  const role = /^serial/i.test(head[1]!) ? "serial" : "lot";
  return rows.map((row) => {
    const scope = blank();
    readTableCell(scope, "model", row, 1, start, emit);
    readTableCell(scope, role, row, 2, start, emit);
    return scope;
  });
}

// `SN1 (Lot A), SN2 (Lot B)` requires both identifiers from the same pair.
function readSerialLots(
  scope: RecallScope,
  raw: string,
  offset: number,
  emit: Add,
): RecallScope[] | undefined {
  const pairs = [
    ...raw.matchAll(
      /\s*([A-Z0-9][\w.+-]{2,63})\s*\(\s*Lot\s*(?:(?:Number|No\.?|#)\s*)?:?\s*([A-Z0-9][\w.+-]{1,63})\s*\)[\s,;.]*/dgiy,
    ),
  ];
  const last = pairs.at(-1);
  if (!last || last.index + last[0].length !== raw.length) return;
  return pairs.map((pair) => {
    const clause: RecallScope = { ...scope, serials: [], lots: [] };
    readTableCell(clause, "serial", pair, 1, offset, emit);
    readTableCell(clause, "lot", pair, 2, offset, emit);
    return clause;
  });
}

function readSerialVersions(
  text: string,
  start: number,
  offset: number,
  emit: Add,
) {
  const identity = scan(text.slice(0, start), emit).at(-1) ?? blank();
  const at = start + offset;
  const scopes = [];
  for (const pair of text.slice(at).matchAll(/[^,;\r\n]+/g)) {
    const begin = at + pair.index;
    const value =
      /^\s*([A-Z0-9][\w.-]*)\s*\/\s*([A-Z]*\.?\d[\w.-]*)[.\s]*$/i.exec(pair[0]);
    if (!value) {
      emit(
        begin,
        begin + pair[0].length,
        "unparsed",
        "Review serial and software pair",
      );
      continue;
    }
    const serialAt = begin + pair[0].indexOf(value[1]!);
    const versionAt = begin + pair[0].indexOf(value[2]!, pair[0].indexOf("/"));
    const clause: RecallScope = { ...identity, serials: [], software: [] };
    interpret(
      clause,
      { role: "serial", start: serialAt, end: serialAt },
      value[1]!,
      serialAt,
      emit,
      false,
    );
    interpret(
      clause,
      { role: "software", start: versionAt, end: versionAt },
      value[2]!,
      versionAt,
      emit,
      false,
    );
    scopes.push(clause);
  }
  return scopes.length ? scopes : [identity];
}

function lotPairs(
  scope: RecallScope,
  raw: string,
  offset: number,
  emit: Add,
): RecallScope[] | undefined {
  const matches = [
    ...raw.matchAll(
      /(?:^|[,;])\s*([\w.+-]+)\s*\((?:exp(?:iry|iration)?\.?\s*:?\s*)?([^()]+)\)\s*/gi,
    ),
  ];
  if (
    !matches.length ||
    (matches.map((part) => part[0]).join("").length !==
      raw.replace(/[;,\s]+$/, "").length &&
      matches.map((part) => part[0]).join("").length !== raw.length)
  )
    return;
  const result: RecallScope[] = [];
  for (const pair of matches) {
    const begin = offset + pair.index;
    const value = pair[1]!;
    const atLot = begin + pair[0].indexOf(value);
    const atDate = begin + pair[0].lastIndexOf(pair[2]!);
    const date = readDateScope(pair[2]!);
    if (!date || date.length !== pair[2]!.length) return;
    const clause: RecallScope = {
      ...scope,
      lots: [],
      expiryDates: [date.value],
    };
    interpret(
      clause,
      { role: "lot", start: atLot, end: atLot },
      value,
      atLot,
      emit,
      false,
    );
    emit(atDate, atDate + pair[2]!.length, "expiry", "Expiry for this lot");
    result.push(clause);
  }
  return result;
}

function readDiLotPairs(
  scope: RecallScope,
  raw: string,
  offset: number,
  emit: Add,
) {
  const header = /^\s*\(Kit Lot Numbers?\)\s*[:=]?\s*/i.exec(raw);
  if (!header) return;
  const remainder = raw.slice(header[0].length);
  const rows = [...remainder.matchAll(/[^;]+/g)].map((part) => ({
    match: /^\s*(\d{12,14})\s*\(([^()]+)\)\s*[.,]?\s*$/.exec(part[0]),
    start: offset + header[0].length + part.index,
  }));
  if (!rows.length || rows.some((row) => !row.match)) return;
  return rows.map(({ match, start }) => {
    const clause: RecallScope = { ...scope, udiDIs: [], lots: [] };
    const di = match![1]!;
    const atDi = start + match![0].indexOf(di);
    const atLot = start + match![0].indexOf(match![2]!, match![0].indexOf("("));
    interpret(
      clause,
      { role: "di", start: atDi, end: atDi },
      di,
      atDi,
      emit,
      false,
    );
    interpret(
      clause,
      { role: "lot", start: atLot, end: atLot },
      match![2]!,
      atLot,
      emit,
      false,
    );
    return clause;
  });
}

function readTableCell(
  scope: RecallScope,
  role: SpanRole,
  match: RegExpExecArray,
  group: number,
  offset: number,
  emit: Add,
) {
  const start = offset + match.indices![group]![0];
  const value =
    role === "di" ? match[group]!.replace(/^\)/, " ") : match[group]!;
  interpret(scope, { role, start, end: start }, value, start, emit, false);
}

function readAllDiRows(text: string, emit: Add): RecallScope[] | undefined {
  const head =
    /^(?:Lot Code:\s*)?All (?:lots?|serial numbers?|units?)\s*[;/]\s*UDI(?:[-/]DI)?\s*:\s*/i.exec(
      text,
    );
  if (!head) return;
  const start = head[0].length;
  const raw = text.slice(start);
  const rows = [
    ...raw.matchAll(
      /\s*([A-Z0-9][\w.+-]{1,63}?)\s*[-:]\s*(?:\(01\))?(\d{12,14})(?=[\s;,.]|$)[;,]?/dgiy,
    ),
  ];
  const last = rows.at(-1);
  if (
    rows.length < 2 ||
    trimField(raw.slice(last!.index! + last![0].length)).value
  )
    return;
  emit(0, start, "all", "All units for the listed model and DI pairs");
  return rows.map((row) => {
    const scope = { ...blank(), allUnits: true };
    readTableCell(scope, "model", row, 1, start, emit);
    readTableCell(scope, "di", row, 2, start, emit);
    return scope;
  });
}

function readTable(
  text: string,
  start: number,
  emit: Add,
  axis: "lot" | "serial" | "software",
  expiryColumn: boolean,
) {
  const result: RecallScope[] = [];
  const table = text.slice(start);
  const rows = table.split(
    /;|\r?\n|(?:,\s*|(?<=\))\.\s+)(?=[A-Z0-9][\w.+-]{1,95}[/-]\s*(?:\d{12,14}|01\d{14})\s*\/)/i,
  );
  let cursor = 0;
  for (const raw of rows) {
    const index = table.indexOf(raw, cursor);
    cursor = index + raw.length;
    const offset = start + index;
    const scope = blank();
    const match =
      /^\s*([A-Z0-9][\w.+-]{1,95}?)\s*(?:\/|-(?=\d{12,14}\s*\/))\s*([^/]+)\/\s*(\S[\s\S]*)$/di.exec(
        raw,
      );
    if (!match) {
      const noDi =
        axis === "software"
          ? /^\s*([A-Z0-9][\w.+-]{1,95})\s*\/\s*([A-Z]*\d+(?:\.\d+){1,6})[.\s]*$/di.exec(
              raw,
            )
          : null;
      if (noDi) {
        readTableCell(scope, "model", noDi, 1, offset, emit);
        readTableCell(scope, "software", noDi, 2, offset, emit);
        result.push(scope);
      } else
        emit(
          offset,
          offset + raw.length,
          "unparsed",
          "Review unrecognized product row",
        );
      continue;
    }
    readTableCell(scope, "model", match, 1, offset, emit);
    readTableCell(scope, "di", match, 2, offset, emit);
    const valueAt = offset + match.indices![3]![0];
    const value = match[3]!;
    if (expiryColumn) {
      const columns = /^([^/]+)\/\s*(.+)$/ds.exec(value);
      if (columns) {
        readTableCell(scope, axis, columns, 1, valueAt, emit);
        readTableCell(scope, "expiry", columns, 2, valueAt, emit);
      } else
        emit(
          valueAt,
          offset + raw.length,
          "unparsed",
          "Verify the expiry column",
        );
      result.push(scope);
    } else if (axis === "lot" && /\(\s*\d/.test(value)) {
      // An expiry written beside a lot applies to that lot alone.
      for (const pair of value
        .replace(/[.\s]+$/, "")
        .matchAll(/[^,()]*\([^()]+\)|[^,()]+/g)) {
        const begin = valueAt + pair.index;
        const columns = /^\s*([\w.+-]+)\s*\(([^()]+)\)\s*$/d.exec(pair[0]);
        if (!columns) {
          emit(
            begin,
            begin + pair[0].length,
            "unparsed",
            "Review lot and expiration pair",
          );
          continue;
        }
        const clause = { ...scope, lots: [] as IdentifierRule[] };
        readTableCell(clause, "lot", columns, 1, begin, emit);
        readTableCell(clause, "expiry", columns, 2, begin, emit);
        result.push(clause);
      }
    } else {
      readTableCell(scope, axis, match, 3, offset, emit);
      result.push(scope);
    }
  }
  return result;
}

function joinCode(recall: Notice) {
  if (!recall.moreCode) return { joined: recall.code, gap: 0 };
  const left = /(\w+)\s+(\w+)$/.exec(recall.code);
  const right = /^(\w+)\s+(\w+)/.exec(recall.moreCode);
  const split = recall.code.length >= 32500;
  const whole =
    left &&
    right &&
    left[1]!.length === left[2]!.length &&
    left[2]!.length === right[1]!.length &&
    right[1]!.length === right[2]!.length;
  const splitToken = !!(
    left &&
    right &&
    left[1]!.length === left[2]!.length + right[1]!.length &&
    left[1]!.length === right[2]!.length
  );
  const touching =
    /[A-Z0-9]$/i.test(recall.code) && /^[A-Z0-9]/i.test(recall.moreCode);
  const gap =
    !split || whole ? 1 : !touching && /\d+\)$/.test(recall.code) ? 1 : 0;
  return {
    joined: recall.code + (gap ? "\n" : "") + recall.moreCode,
    gap,
    ambiguous: split && touching && !whole && !splitToken,
  };
}

export function parseRecall(recall: Notice): CodeSpec {
  const spans: Span[] = [];
  const unparsed: Span[] = [];
  function add(
    text: string,
    source: Source,
    start: number,
    end: number,
    role: SpanRole,
    label: string,
  ) {
    const fragment = trimField(text.slice(start, end));
    if (!fragment.value) return;
    const offset = start + fragment.start;
    (role === "unparsed" ? unparsed : spans).push({
      source,
      start: offset,
      end: offset + fragment.value.length,
      role,
      label,
    });
  }
  const { joined, gap, ambiguous } = joinCode(recall);
  if (ambiguous)
    add(
      recall.moreCode,
      "moreCode",
      0,
      Math.min(32, recall.moreCode.length),
      "unparsed",
      "Verify the FDA continuation boundary",
    );
  const product =
    scan(
      recall.product,
      (start, end, role, label) =>
        add(recall.product, "product", start, end, role, label),
      true,
    )[0] ?? blank();
  const productModelKeys = new Set(product.models.map(modelKey));
  const groups = scan(
    joined,
    (start, end, role, label) => {
      const endCode = recall.code.length;
      const startMore = endCode + gap;
      if (start < endCode)
        add(recall.code, "code", start, Math.min(endCode, end), role, label);
      if (end > startMore)
        add(
          recall.moreCode,
          "moreCode",
          Math.max(0, start - startMore),
          end - startMore,
          role,
          label,
        );
    },
    false,
    recall.product,
    productModelKeys,
  );
  const actionScopes = groups.length ? groups : [product];
  const modelCount = productModelKeys.size;
  if (groups.length === 1) {
    const scope = groups[0]!;
    // A single shared product identity can supply context for a code-only lot/serial list.
    if (
      !scope.models.length &&
      (modelCount === 1 || (!scope.udiDIs.length && scope.allUnits))
    )
      scope.models.push(...product.models);
    if (
      !scope.udiDIs.length &&
      new Set(product.udiDIs.map((di) => di.itemReference)).size === 1
    )
      scope.udiDIs.push(...product.udiDIs);
    if (!scope.hibcDIs?.length && new Set(product.hibcDIs ?? []).size === 1)
      scope.hibcDIs = product.hibcDIs;
  }

  const combined = compact({
    models: [
      ...actionScopes.flatMap((scope) => scope.models),
      ...product.models,
    ],
    udiDIs: [
      ...actionScopes.flatMap((scope) => scope.udiDIs),
      ...product.udiDIs,
    ],
    hibcDIs: [
      ...actionScopes.flatMap((scope) => scope.hibcDIs ?? []),
      ...(product.hibcDIs ?? []),
    ],
    lots: actionScopes.flatMap((scope) => scope.lots),
    serials: actionScopes.flatMap((scope) => scope.serials),
    allUnits: actionScopes.some((scope) => scope.allUnits),
  });
  const productMarket = /(?:^|[,;])\s*(OUS(?:[- ]only)?)\s*(?=[,;]|$)/i.exec(
    recall.product,
  );
  const market = productMarket
    ? [{ kind: "market" as const, wording: productMarket[1]! }]
    : [];
  const scopes = coalesce(
    actionScopes.map((scope) => {
      const complete = compact(scope);
      if (product.software?.length)
        complete.software = [
          ...new Set([...(complete.software ?? []), ...product.software]),
        ];
      if (product.restrictions?.length || market.length) {
        complete.restrictions = [
          ...new Set([
            ...(complete.restrictions ?? []),
            ...(product.restrictions ?? []),
            ...market,
          ]),
        ];
      }
      return complete;
    }),
  );
  const manufactureDates = uniqueDates(
    scopes.flatMap((scope) => scope.manufactureDates ?? []),
  );
  const expiryDates = uniqueDates(
    scopes.flatMap((scope) => scope.expiryDates ?? []),
  );
  const readable = hasIdentity(combined) || scopes.some(hasScope);
  const complete =
    !unparsed.length &&
    scopes.every((scope) => hasIdentity(scope) && hasScope(scope));
  return {
    ...combined,
    ...(manufactureDates.length === 1
      ? { mfgDateRange: manufactureDates[0] }
      : {}),
    ...(expiryDates.length === 1 ? { expiryDateRange: expiryDates[0] } : {}),
    scopes,
    spans,
    unparsed,
    confidence: complete ? "full" : readable ? "partial" : "unparsed",
  };
}
