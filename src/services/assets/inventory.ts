import { randomUUID } from "node:crypto";
import {
  chunks,
  limited,
  rows,
  saveSetting,
  setting,
  stamp,
  unpack,
  write,
  writeRows,
} from "../../db/sql";
import type { Device, DeviceStatus } from "../../shared/domain";
import { DomainError } from "../../shared/errors";
import { audited } from "../audit/ledger";
import { hibcKey, readHibc } from "../gs1/hibc";
import { packagingReference, readDI } from "../gs1/gtin";
import { manufacturerKey } from "../matcher/match";
import { modelKey, normalizeIdentifier } from "../parser/identifiers";
import { parserVersion } from "../parser/parse";
import { type AssetObject, type Assets, getValue } from "./client";
import {
  type AssetsConfig,
  assetBody,
  requireAssets,
  statuses,
} from "./schema";

export interface InventoryPointer {
  generation: string;
  at: string;
  count: number;
  parser?: number;
}

const date = (value: string) =>
  /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
const split = (value: string) =>
  value
    .split(/[,;\n]/)
    .map((value) => value.trim())
    .filter(Boolean);

function deviceReader(
  config: AssetsConfig,
  related: Record<string, Map<string, AssetObject>>,
) {
  return (object: AssetObject): Device => {
    function value(
      name: keyof AssetsConfig["types"],
      item: AssetObject | undefined,
      field: string,
    ) {
      return item
        ? getValue(item, config.types[name].attributes[field] ?? "")
        : "";
    }
    const d = (field: string) => value("Device", object, field);
    const model = related["Device Model"]?.get(d("Model"));
    const m = (field: string) => value("Device Model", model, field);
    const firm = related.Manufacturer?.get(m("Manufacturer"));
    const department = related.Department?.get(d("Department"));
    const status = d("Recall status");
    return {
      id: object.id,
      assetTag: d("Asset tag") || object.label,
      model: m("Model number"),
      serial: d("Serial"),
      lot: d("Lot"),
      mfgDate: date(d("Manufacture date")),
      di: m("UDI-DI"),
      packagingDIs: split(m("Packaging DIs")),
      manufacturer: firm?.label ?? "",
      manufacturerAliases: split(value("Manufacturer", firm, "Aliases")),
      family: m("FDA Product Code") || m("Product family"),
      departmentId: d("Department") || "unassigned",
      department: department?.label ?? "Unassigned",
      assignee: value("Department", department, "Clinical engineering contact"),
      location: d("Location detail"),
      status: statuses.find((item) => item === status) ?? "In service",
      activeRecalls: split(d("Active recall")),
      updatedAt: object.updated ?? "",
    };
  };
}

type AssetsConnection = { client: Assets; config: AssetsConfig };

async function reader({ client, config }: AssetsConnection) {
  const related: Record<string, Map<string, AssetObject>> = {};
  for (const name of ["Manufacturer", "Device Model", "Department"] as const) {
    const items = new Map<string, AssetObject>();
    for await (const objects of client.query(
      "objectTypeId = " + config.types[name].id + " ORDER BY Key",
    )) {
      for (const object of objects) items.set(object.id, object);
    }
    related[name] = items;
  }
  return deviceReader(config, related);
}

// Assets touches this timestamp without changing anything the index uses.
const fingerprint = (device: Device) =>
  JSON.stringify(
    Object.entries({ ...device, updatedAt: "" }).sort(([a], [b]) =>
      a < b ? -1 : 1,
    ),
  );

/** Compares Assets with the stored index itself, which holds also update. */
async function unchanged(generation: string, devices: Device[]) {
  const current = new Map(
    devices.map((device) => [device.id, fingerprint(device)]),
  );
  let after = "";
  let seen = 0;
  while (true) {
    const page = await rows<{ object_id: string; data: Device | string }>(
      "SELECT object_id,data FROM device_index WHERE generation=? AND object_id>? ORDER BY object_id " +
        limited(500),
      generation,
      after,
    );
    for (const { object_id, data } of page)
      if (current.get(object_id) !== fingerprint(unpack(data))) return false;
    seen += page.length;
    if (page.length < 500) return seen === current.size;
    after = page.at(-1)!.object_id;
  }
}

export async function syncDevices() {
  const established = await requireAssets();
  const { client, config } = established;
  const convert = await reader(established);
  const found: Device[] = [];
  for await (const page of client.query(
    "objectTypeId = " + config.types.Device.id + " ORDER BY Key",
  ))
    found.push(...page.map(convert));
  const previous = await setting<InventoryPointer>("inventory");
  // A new generation makes every notice match again, so keep an identical one.
  if (
    previous?.parser === parserVersion &&
    (await unchanged(previous.generation, found))
  ) {
    const pointer = { ...previous, at: stamp() };
    await saveSetting("inventory", pointer);
    return pointer;
  }
  const generation = randomUUID();
  for (const devices of chunks(found, 100)) {
    const records = devices.map((device) => {
      const each = readDI(device.di);
      return [
        generation,
        device.id,
        device.assetTag.toUpperCase(),
        normalizeIdentifier(device.serial),
        normalizeIdentifier(device.lot),
        modelKey(device.model),
        "value" in each ? each.value.gtin : "",
        "value" in each ? packagingReference(each.value) : "",
        manufacturerKey(device.manufacturer),
        JSON.stringify(device),
      ];
    });
    await writeRows(
      "INSERT INTO device_index (generation,object_id,asset_tag,serial,lot,model_key,di,package_ref,firm,data)",
      records,
    );
    const keys = devices.flatMap((device) => {
      const identities = [
        ["model", modelKey(device.model)],
        ...[device.manufacturer, ...device.manufacturerAliases].map((name) => [
          "firm",
          manufacturerKey(name),
        ]),
        ...[device.di, ...device.packagingDIs].flatMap((input, index) => {
          const di = readDI(input);
          const hibc = "value" in di ? undefined : readHibc(input);
          return "value" in di
            ? [
                ["di", di.value.gtin],
                ...(index === 0
                  ? [["package", packagingReference(di.value)]]
                  : []),
              ]
            : hibc
              ? [["di", hibcKey(hibc)]]
              : [];
        }),
      ];
      const unique = new Map(
        identities
          .filter(([, key]) => key)
          .map(([kind, key]) => [kind + ":" + key, [kind, key]]),
      );
      return [...unique.values()].map(([kind, key]) => [
        generation,
        kind,
        key,
        device.id,
      ]);
    });
    await writeRows(
      "INSERT INTO device_identity (generation,kind,value_key,object_id)",
      keys,
    );
  }
  const pointer: InventoryPointer = {
    generation,
    at: stamp(),
    count: found.length,
    parser: parserVersion,
  };
  await saveSetting("inventory", pointer);
  if (previous) {
    // Keep one prior generation for readers that captured its pointer before the swap.
    await write(
      "DELETE FROM device_identity WHERE generation NOT IN (?,?)",
      generation,
      previous.generation,
    );
    await write(
      "DELETE FROM device_index WHERE generation NOT IN (?,?)",
      generation,
      previous.generation,
    );
  }
  return pointer;
}

export async function inventoryPage(after: string, limit: number) {
  const pointer = await setting<InventoryPointer>("inventory");
  if (!pointer) return { pointer: null, devices: [], next: "" };
  const page = await rows<{ data: Device | string }>(
    "SELECT data FROM device_index WHERE generation=? AND object_id>? ORDER BY object_id " +
      limited(limit),
    pointer.generation,
    after,
  );
  const devices = page.map(({ data }) => unpack(data));
  return {
    pointer,
    devices,
    next: devices.length === limit ? (devices.at(-1)?.id ?? "") : "",
  };
}

export async function findDevice(identifier: string) {
  const pointer = await setting<InventoryPointer>("inventory");
  if (!pointer)
    throw new DomainError(
      "missing",
      "The equipment register has not been synced.",
    );
  const key = normalizeIdentifier(identifier);
  const entries = await rows<{ data: Device | string }>(
    "SELECT data FROM device_index WHERE generation=? AND (asset_tag=? OR serial=?) LIMIT 2",
    pointer.generation,
    key,
    key,
  );
  if (entries.length > 1)
    throw new DomainError(
      "conflict",
      "More than one device uses that identifier. Enter its unique asset tag.",
    );
  return entries[0] ? unpack(entries[0].data) : undefined;
}

export async function equipmentWriter() {
  const { client, config } = await requireAssets();
  const convert = await reader({ client, config });
  return {
    read: async (objectId: string) => convert(await client.object(objectId)),
    async change(
      device: Device,
      number: string,
      actor: string,
      operation: "apply" | "close",
      terminal?: DeviceStatus,
    ) {
      const active = new Set(device.activeRecalls);
      if (operation === "apply") active.add(number);
      else if (terminal) active.delete(number);
      const status =
        device.status === "Retired"
          ? "Retired"
          : active.size
            ? "Sequestered"
            : (terminal ?? "Sequestered");
      const desired = [...active].sort().join(", ");
      const body = assetBody(
        config.types.Device,
        { "Recall status": status, "Active recall": desired },
        true,
      );
      const at = await audited({
        id: "assets:" + operation + ":" + number + ":" + device.id,
        actor,
        action: "Assets " + status,
        target: device.assetTag,
        before: { status: device.status, active: device.activeRecalls },
        after: { status, active: [...active] },
        reconcile: async () =>
          device.status === status &&
          [...device.activeRecalls].sort().join(", ") === desired
            ? stamp()
            : undefined,
        apply: async () => {
          const updated = convert(await client.update(device.id, body));
          if (
            updated.status !== status ||
            [...updated.activeRecalls].sort().join(", ") !== desired
          ) {
            throw new DomainError(
              "upstream",
              "Assets has not confirmed the requested device status.",
            );
          }
          return stamp();
        },
      });
      const pointer = await setting<InventoryPointer>("inventory");
      if (pointer)
        await write(
          "UPDATE device_index SET data=JSON_SET(data,'$.status',?,'$.activeRecalls',CAST(? AS JSON)) WHERE generation=? AND object_id=?",
          status,
          JSON.stringify([...active].sort()),
          pointer.generation,
          device.id,
        );
      return at;
    },
  };
}
