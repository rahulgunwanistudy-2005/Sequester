import type {
  CodeSpec,
  DateRange,
  Device,
  Evidence,
  IdentifierRule,
  Match,
  Recall,
  RecallScope,
} from "../../shared/domain";
import { hibcKey, readHibc } from "../gs1/hibc";
import { packagingReference, readDI } from "../gs1/gtin";
import {
  modelKey,
  normalizeIdentifier,
  rangeContains,
} from "../parser/identifiers";

export const manufacturerKey = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(
      /\b(?:incorporated|inc|llc|ltd|limited|corp|corporation|company|co|plc|gmbh)\b/g,
      " ",
    )
    .trim()
    .replace(/\s+/g, " ");

const families: [string, RegExp][] = [
  ["infusion-pump", /\b(?:infusion|syringe|volumetric|iv)\s+pumps?\b/i],
  ["monitor", /\b(?:patient|vital signs?)\s+monitors?\b/i],
  ["ventilator", /\bventilators?\b/i],
  ["defibrillator", /\bdefibrillators?\b/i],
  ["suture", /\bsutures?\b/i],
  ["tourniquet", /\btourniquets?\b/i],
  ["catheter", /\bcatheters?\b/i],
];

export function familyKey(product: string): string {
  return families.find(([, pattern]) => pattern.test(product))?.[0] ?? "";
}

function compileRules(rules: IdentifierRule[]) {
  const list = new Set(
    rules.flatMap((rule) =>
      rule.kind === "list" ? rule.values.map(normalizeIdentifier) : [],
    ),
  );
  const special = rules.filter((rule) => rule.kind !== "list");
  const all = special.some((rule) => rule.kind === "all");
  return (input: string) => {
    if (all) return true;
    const value = normalizeIdentifier(input);
    return (
      !!value &&
      (list.has(value) ||
        special.some((rule) => {
          switch (rule.kind) {
            case "range":
              return rangeContains(rule.from, rule.to, value);
            case "bound": {
              if (
                !/^\d+$/.test(value) ||
                (value.length !== rule.value.length &&
                  (/^0\d/.test(value) || /^0\d/.test(rule.value)))
              )
                return false;
              const order =
                value.length === rule.value.length
                  ? Number(value > rule.value) - Number(value < rule.value)
                  : value.length - rule.value.length;
              switch (rule.operator) {
                case "lt":
                  return order < 0;
                case "lte":
                  return order <= 0;
                case "gt":
                  return order > 0;
                case "gte":
                  return order >= 0;
                default:
                  return false;
              }
            }
            case "prefix":
              return value.startsWith(rule.value);
            case "suffix":
              return value.endsWith(rule.value);
            default:
              return false;
          }
        }))
    );
  };
}

function legacyScope(spec: CodeSpec): RecallScope {
  return {
    models: spec.models,
    udiDIs: spec.udiDIs,
    hibcDIs: spec.hibcDIs,
    lots: spec.lots,
    serials: spec.serials,
    allUnits: spec.allUnits,
    ...(spec.mfgDateRange ? { manufactureDates: [spec.mfgDateRange] } : {}),
    ...(spec.expiryDateRange ? { expiryDates: [spec.expiryDateRange] } : {}),
  };
}

function scopeIndex(scopes: RecallScope[]) {
  const index = new Map<string, Set<CompiledScope>>();
  function attach(key: string, scope: CompiledScope) {
    const list = index.get(key);
    if (list) list.add(scope);
    else index.set(key, new Set([scope]));
  }
  for (const scope of scopes) {
    const compiled = {
      raw: scope,
      models: new Set(scope.models.map(modelKey).filter(Boolean)),
      dis: new Set([
        ...scope.udiDIs.map((di) => di.gtin),
        ...(scope.hibcDIs ?? []).map(hibcKey),
      ]),
      references: new Set(scope.udiDIs.map(packagingReference).filter(Boolean)),
      lot: compileRules(scope.lots),
      serial: compileRules(scope.serials),
    };
    for (const key of compiled.models) attach("model:" + key, compiled);
    for (const key of compiled.dis) attach("di:" + key, compiled);
    for (const key of compiled.references) attach("package:" + key, compiled);
  }
  return index;
}

interface CompiledScope {
  raw: RecallScope;
  models: Set<string>;
  dis: Set<string>;
  references: Set<string>;
  lot: (value: string) => boolean;
  serial: (value: string) => boolean;
}

function containsDate(intervals: DateRange[], date: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    intervals.some(
      ({ from, to }) => (!from || date >= from) && (!to || date <= to),
    )
  );
}

const rank = { exact: 3, probable: 2, excluded: 1, possible: 0 } as const;

export function prepareMatch(
  spec: CodeSpec,
  recall: Pick<Recall, "firm" | "product" | "productCode">,
) {
  const models = new Set(spec.models.map(modelKey).filter(Boolean));
  const dis = new Set([
    ...spec.udiDIs.map((di) => di.gtin),
    ...(spec.hibcDIs ?? []).map(hibcKey),
  ]);
  const references = new Set(
    spec.udiDIs.map(packagingReference).filter(Boolean),
  );
  const firm = manufacturerKey(recall.firm);
  const productFamily = familyKey(recall.product);
  const family = recall.productCode || productFamily;
  const index = scopeIndex(
    spec.scopes?.length ? spec.scopes : [legacyScope(spec)],
  );

  function match(device: Device): Match | undefined {
    const read = readDI(device.di);
    const each = "value" in read ? read.value : undefined;
    const ref = each ? packagingReference(each) : "";
    const recorded = new Set(each ? [each.gtin] : []);
    if (!each) {
      const hibc = readHibc(device.di);
      if (hibc) recorded.add(hibcKey(hibc));
    }
    for (const input of device.packagingDIs) {
      const di = readDI(input);
      if ("value" in di) recorded.add(di.value.gtin);
      else {
        const hibc = readHibc(input);
        if (hibc) recorded.add(hibcKey(hibc));
      }
    }
    const model = modelKey(device.model);
    const candidates = new Set<CompiledScope>();
    const matchedModels = index.get("model:" + model);
    const add = (key: string) => {
      for (const scope of index.get(key) ?? []) candidates.add(scope);
    };
    if (model) add("model:" + model);
    for (const di of recorded) add("di:" + di);
    if (ref) add("package:" + ref);
    const manufacturer =
      !!firm &&
      [device.manufacturer, ...device.manufacturerAliases].some(
        (name) => manufacturerKey(name) === firm,
      );

    // A DI can be repeated for several catalogued products in the same notice.
    // Keep an explicitly recorded model in its own row when the DI is shared.
    const shared = new Set<string>();
    for (const id of recorded) {
      const groups = index.get("di:" + id);
      if (!groups || groups.size < 2) continue;
      const products = new Set<string>();
      for (const group of groups)
        for (const key of group.models) products.add(key);
      if (products.size > 1) shared.add(id);
    }
    let best: Match | undefined;
    for (const scope of candidates) {
      const exactDI = [...recorded].some((di) => scope.dis.has(di));
      const packaging = !exactDI && scope.references.has(ref);
      const exactModel = scope.models.has(model);
      const sharedIdentity =
        [...shared].some((id) => scope.dis.has(id)) && !exactModel;
      if (sharedIdentity && matchedModels?.size) continue;
      const evidence: Evidence[] = [];
      const result = (tier: Match["tier"]): Match => ({
        device,
        tier,
        evidence,
        decision: "pending",
      });

      if (exactDI)
        evidence.push({
          role: "di",
          message: "UDI-DI matches a recorded packaging level",
        });
      if (packaging)
        evidence.push({
          role: "di",
          message: "Same item reference, packaging level differs",
        });
      if (exactModel)
        evidence.push({
          role: "model",
          message: "Model matches " + device.model,
        });
      if (device.status === "Retired") {
        evidence.push({
          role: "review",
          message: "Device already retired in Assets",
        });
        return result("excluded");
      }

      const raw = scope.raw;
      const missing: string[] = [];
      const outside: string[] = [];
      const tests = [
        {
          role: "lot",
          name: "Lot",
          value: device.lot,
          present: raw.lots.length > 0,
          fits: scope.lot(device.lot),
        },
        {
          role: "serial",
          name: "Serial",
          value: device.serial,
          present: raw.serials.length > 0,
          fits: scope.serial(device.serial),
        },
        {
          role: "manufacture",
          name: "Manufacture date",
          value: device.mfgDate,
          present: !!raw.manufactureDates?.length,
          fits: containsDate(raw.manufactureDates ?? [], device.mfgDate),
        },
      ] as const;
      let matchedScope = raw.allUnits;
      for (const { role, name, value, present, fits } of tests) {
        if (!present) continue;
        if (fits) {
          matchedScope = true;
          evidence.push({
            role,
            message: value
              ? name + " in recall scope: " + value
              : "All " + name.toLowerCase() + " values included",
          });
        } else if (value) outside.push(name + " " + value);
        else missing.push(name.toLowerCase());
      }
      if (raw.allUnits)
        evidence.push({ role: "all", message: "Notice lists all units" });
      if (raw.expiryDates?.length) missing.push("expiry date");
      if (raw.distributionDates?.length) missing.push("distribution date");
      if (raw.software?.length) missing.push("software version");
      const lotKey = normalizeIdentifier(device.lot);
      for (const restriction of raw.restrictions ?? []) {
        if (!restriction.lot || !lotKey || restriction.lot === lotKey) {
          missing.push(restriction.kind.replace(/-/g, " "));
          evidence.push({ role: "restriction", message: restriction.wording });
        }
      }
      if (missing.length)
        evidence.push({
          role: "review",
          message: "Evidence unavailable: " + missing.join(", "),
        });
      const conflict =
        !exactDI &&
        !packaging &&
        ((recorded.size > 0 && scope.dis.size > 0) ||
          (firm && device.manufacturer && !manufacturer));
      if (sharedIdentity)
        evidence.push({
          role: "review",
          message:
            "UDI-DI is shared by several product rows. Record the model to disambiguate.",
        });
      if (conflict)
        evidence.push({
          role: "review",
          message: "Model matches but manufacturer or recorded DI differs",
        });
      if (spec.confidence !== "full")
        evidence.push({
          role: "review",
          message: "Review the original notice for additional restrictions",
        });
      if (outside.length)
        evidence.push({
          role: "review",
          message:
            outside.join(", ") + " outside this product's published rules",
        });

      const tier =
        spec.confidence !== "full" || conflict || sharedIdentity
          ? "probable"
          : outside.length
            ? "excluded"
            : matchedScope && !missing.length && !packaging
              ? "exact"
              : "probable";
      const found = result(tier);
      if (tier === "exact") return found;
      if (
        !best ||
        rank[tier] > rank[best.tier] ||
        (tier === best.tier && evidence.length > best.evidence.length)
      )
        best = found;
    }
    if (best) return best;

    if (
      models.has(model) ||
      [...recorded].some((di) => dis.has(di)) ||
      references.has(ref)
    ) {
      return {
        device,
        tier: "probable",
        decision: "pending",
        evidence: [
          {
            role: "review",
            message: "Product identity found without a linked recall scope",
          },
        ],
      };
    }
    if (
      !manufacturer ||
      !family ||
      (family !== device.family && productFamily !== device.family)
    )
      return;
    return {
      device,
      tier: "possible",
      decision: "pending",
      evidence: [
        {
          role: "identity",
          message: "Only the manufacturer and product type match",
        },
      ],
    };
  }

  return {
    match,
    models: [...models],
    dis: [...dis],
    references: [...references],
    firm,
  };
}
