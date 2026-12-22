import { randomUUID } from "node:crypto";
import { rows, saveSetting, setting } from "../../db/sql";
import type { CodeSpec, Recall } from "../../shared/domain";
import { DomainError } from "../../shared/errors";
import { audited } from "../audit/ledger";
import { daysAgo } from "../fda/client";
import { cacheRecall, liveFDA, reading } from "../fda/store";
import { checkDigit } from "../gs1/gtin";
import { familyKey, manufacturerKey } from "../matcher/match";
import { parseRecall } from "../parser/parse";
import { type AssetObject, getValue, quoteAql } from "./client";
import { assetBody, requireAssets } from "./schema";
import { syncDevices } from "./inventory";

const departments = [
  "ICU",
  "Emergency",
  "Operating room",
  "Cardiology",
  "Oncology infusion",
  "Biomed workshop",
];
const unrelated = [
  ["Infusion pump", "IV", "infusion-pump"],
  ["Patient monitor", "MON", "monitor"],
  ["Ventilator", "VENT", "ventilator"],
  ["Defibrillator", "DEF", "defibrillator"],
  ["Suture stock", "SUT", "suture"],
  ["Tourniquet", "TQ", "tourniquet"],
] as const;

interface Plan {
  epoch: string;
  numbers: string[];
}
type Connection = Awaited<ReturnType<typeof requireAssets>>;
type Type = keyof Connection["config"]["types"];

function firstCode(rules: CodeSpec["lots"]) {
  const rule = rules[0];
  if (rule?.kind === "list") return rule.values[0] ?? "";
  if (rule?.kind === "range") return rule.from;
  if (rule?.kind === "bound") {
    const value = BigInt(rule.value);
    if (rule.operator === "lte" || rule.operator === "gte") return rule.value;
    if (rule.operator === "lt" && value === 0n) return "";
    return (value + (rule.operator === "lt" ? -1n : 1n))
      .toString()
      .padStart(rule.value.length, "0");
  }
  if (rule?.kind === "prefix") return rule.value + "001";
  if (rule?.kind === "suffix") return "001" + rule.value;
  return "";
}

async function objectMap(connection: Connection, type: Type) {
  const config = connection.config.types[type];
  const items = new Map<string, AssetObject>();
  for await (const page of connection.client.query(
    "objectTypeId = " + config.id + ' AND "Demo key" IS NOT EMPTY ORDER BY Key',
  )) {
    for (const item of page)
      items.set(getValue(item, config.attributes["Demo key"]!), item);
  }
  return items;
}

async function demoPlan(): Promise<Plan> {
  const previous = await setting<Plan | null>("demo-plan");
  if (previous) return previous;
  const fda = await liveFDA();
  const chosen: string[] = [];
  const events = new Set<string>();
  for (let skip = 0; skip < 700 && chosen.length < 12; skip += 100) {
    const page = await fda.page(
      "report_date:[" + daysAgo(90) + " TO " + daysAgo(0) + "]",
      skip,
      100,
      "report_date:desc",
    );
    for (const { recall, raw } of page.records) {
      const spec = parseRecall(recall);
      if (
        spec.confidence !== "full" ||
        !demoScope(spec) ||
        events.has(recall.eventId)
      )
        continue;
      if (
        !spec.lots.length &&
        !spec.serials.length &&
        !spec.mfgDateRange &&
        !spec.allUnits
      )
        continue;
      await cacheRecall(recall, raw);
      chosen.push(recall.number);
      events.add(recall.eventId);
      if (chosen.length === 12) break;
    }
    if (page.count < 100) break;
  }
  if (!chosen.length)
    throw new DomainError(
      "missing",
      "No recent FDA notice had enough readable evidence to seed a device. Try again after the next FDA release.",
    );
  const plan = { epoch: randomUUID(), numbers: chosen };
  await saveSetting("demo-plan", plan);
  return plan;
}

function demoScope(spec: CodeSpec) {
  return spec.scopes?.find(
    (scope) =>
      !scope.expiryDates?.length &&
      !scope.software?.length &&
      !scope.distributionDates?.length &&
      !scope.restrictions?.length &&
      (scope.models.length || scope.udiDIs.length || scope.hibcDIs?.length) &&
      (scope.lots.length ||
        scope.serials.length ||
        scope.manufactureDates?.length ||
        scope.allUnits),
  );
}

/** One serial number identifies one device, so demo devices never share one. */
export function demoSerials(rules: CodeSpec["serials"]) {
  const listed = rules.flatMap((rule) =>
    rule.kind === "list" ? rule.values : [],
  );
  return [...new Set(listed.length ? listed : [firstCode(rules)])].filter(
    Boolean,
  );
}

function demos(recall: Recall, spec: CodeSpec) {
  const group = demoScope(spec) ?? spec;
  const lot = firstCode(group.lots);
  const serials = demoSerials(group.serials);
  const date =
    "manufactureDates" in group
      ? group.manufactureDates?.[0]
      : spec.mfgDateRange;
  const mfg = date?.from || date?.to || "";
  const id = group.udiDIs[0];
  const eachBody = id && id.indicator !== "9" ? "0" + id.itemReference : "";
  const each = eachBody
    ? eachBody + checkDigit(eachBody)
    : (id?.gtin ?? group.hibcDIs?.[0] ?? "");
  const family = recall.productCode || familyKey(recall.product);
  return { lot, serials, mfg, id, each, family, model: group.models[0] };
}

export async function seedDemo(actor: string) {
  const connection = await requireAssets();
  const plan = await demoPlan();
  const { config, client } = connection;
  const inventories = {
    Manufacturer: await objectMap(connection, "Manufacturer"),
    "Device Model": await objectMap(connection, "Device Model"),
    Department: await objectMap(connection, "Department"),
    Device: await objectMap(connection, "Device"),
  };

  async function ensure(
    type: Type,
    slot: string,
    values: Record<string, string>,
  ) {
    const cfg = config.types[type];
    const demoKey = "sequester-" + plan.epoch + "-" + slot;
    const existing = inventories[type].get(demoKey);
    if (existing) return existing.objectKey;
    const body = assetBody(cfg, { ...values, "Demo key": demoKey });
    const result = await audited({
      id: "demo:" + demoKey,
      actor,
      action: "Create demo Assets object",
      target: slot,
      create: true,
      after: values,
      reconcile: async () => {
        for await (const page of client.query(
          "objectTypeId = " + cfg.id + ' AND "Demo key" = ' + quoteAql(demoKey),
        ))
          return page[0];
      },
      apply: () => client.create(body),
    });
    inventories[type].set(demoKey, result);
    return result.objectKey;
  }

  const groups: string[] = [];
  for (const [index, name] of departments.entries()) {
    groups.push(
      await ensure("Department", "dept-" + index, {
        Name: name,
        Building: "North",
        Floor: String(index + 1),
      }),
    );
  }

  for (const [index, number] of plan.numbers.entries()) {
    const { recall, spec } = await reading(number);
    const {
      lot,
      serials,
      mfg,
      id,
      each,
      family,
      model: parsedModel,
    } = demos(recall, spec);
    const manufacturer = await ensure("Manufacturer", "firm-" + index, {
      Name: recall.firm,
      "Normalised name": manufacturerKey(recall.firm),
    });
    const model = parsedModel ?? "DEMO-" + number;
    const associated = await ensure("Device Model", "model-" + index, {
      Name: model,
      Manufacturer: manufacturer,
      "Model number": model,
      "UDI-DI": each,
      "Packaging DIs": id && id.gtin !== each ? id.gtin : "",
      "Product family": family,
      "FDA Product Code": recall.productCode,
    });
    const alternate = await ensure("Device Model", "alternate-" + index, {
      Name: "Alternate " + model,
      Manufacturer: manufacturer,
      "Model number": "DEMO-ALT-" + index,
      "Product family": family,
    });
    const packaging =
      id && each && id.gtin !== each
        ? await ensure("Device Model", "pack-" + index, {
            Name: model + " / each DI",
            Manufacturer: manufacturer,
            "Model number": model,
            "UDI-DI": each,
            "Product family": family,
          })
        : "";
    const examples = [
      { model: associated, lot, serial: serials[0], mfg },
      { model: associated, lot, serial: serials[1], mfg },
      { model: associated, lot, serial: serials[2], mfg },
      { model: associated, lot: "", serial: "", mfg: "" },
      {
        model: associated,
        lot: lot + "-OUT",
        serial: "DEMO-OUT-" + index,
        mfg: "2000-01-01",
      },
      { model: alternate, lot: "", serial: "", mfg: "" },
      ...(packaging
        ? [{ model: packaging, lot, serial: serials[3], mfg }]
        : []),
    ];
    for (const [position, example] of examples.entries()) {
      if (serials.length && example.serial === undefined) continue;
      const key = "EQ-" + String(index * 10 + position + 1).padStart(4, "0");
      await ensure("Device", key, {
        Name: key,
        "Asset tag": key,
        Model: example.model,
        Lot: example.lot,
        Serial: example.serial ?? "",
        "Manufacture date": example.mfg,
        Department: groups[(index + position) % 6]!,
        "Location detail": "Equipment bay " + (position + 1),
        "Recall status": "In service",
      });
    }
  }

  const vendor = await ensure("Manufacturer", "demo-vendor", {
    Name: "Demo Hospital Training Inventory",
  });
  for (const [index, [name, prefix, family]] of unrelated.entries()) {
    const model = await ensure("Device Model", "stock-" + index, {
      Name: name,
      Manufacturer: vendor,
      "Model number": "DEMO-STOCK-" + prefix,
      "Product family": family,
    });
    // Each request creates a native object. Small batches avoid an Assets burst.
    for (let offset = 0; offset < 50; offset += 5) {
      await Promise.all(
        Array.from({ length: 5 }, (_, position) => {
          const item = offset + position;
          const key = prefix + "-" + String(101 + item).padStart(4, "0");
          return ensure("Device", key, {
            Name: key,
            "Asset tag": key,
            Serial: "TRAINING-" + key,
            Model: model,
            Lot: "STOCK" + (item % 8),
            Department: groups[(index + item) % 6]!,
            "Location detail": "Training bay " + (item + 1),
            "Recall status": "In service",
          });
        }),
      );
    }
  }
  await syncDevices();
  return plan.numbers;
}

export async function resetDemo(actor: string) {
  const plan = await setting<Plan | null>("demo-plan");
  if (!plan) return;
  const connection = await requireAssets();
  const { client, config } = connection;
  const prefix = "sequester-" + plan.epoch + "-";
  const devices = [...(await objectMap(connection, "Device")).entries()].filter(
    ([key]) => key.startsWith(prefix),
  );
  for (const [, object] of devices) {
    const [history] = await rows<{ campaign_id: string }>(
      "SELECT campaign_id FROM campaign_item WHERE object_id=? LIMIT 1",
      object.id,
    );
    const held = getValue(
      object,
      config.types.Device.attributes["Active recall"]!,
    );
    if (history || held)
      throw new DomainError(
        "conflict",
        "Demo equipment with campaign history or a recall hold is preserved. Use a clean site for another demo.",
      );
  }
  for (const type of [
    "Device",
    "Device Model",
    "Department",
    "Manufacturer",
  ] as const) {
    const entries =
      type === "Device"
        ? devices
        : [...(await objectMap(connection, type)).entries()];
    for (const [key, object] of entries) {
      if (!key.startsWith(prefix)) continue;
      await audited({
        id: "reset:" + key,
        actor,
        action: "Delete demo Assets object",
        target: object.objectKey,
        before: { key },
        reconcile: async () => {
          try {
            await client.object(object.id);
          } catch (error) {
            if (error instanceof DomainError && error.code === "missing")
              return true;
            throw error;
          }
        },
        apply: async () => {
          await client.remove(object.id);
          return true;
        },
      });
    }
  }
  await syncDevices();
  await saveSetting("demo-plan", null);
}
