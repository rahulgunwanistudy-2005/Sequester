import { setting, saveSetting } from "../../db/sql";
import { DomainError } from "../../shared/errors";
import { audited } from "../audit/ledger";
import { assetsClient, findWorkspace } from "./client";

const definitions = {
  Manufacturer: { "Normalised name": 0, Aliases: 0, "Demo key": 0 },
  "Device Model": {
    Manufacturer: "Manufacturer",
    "Model/Catalog No.": 0,
    "FDA Product Code": 0,
    "UDI-DI": 0,
    "Packaging DIs": 0,
    "Product family": 0,
    "Demo key": 0,
  },
  Department: {
    Building: 0,
    Floor: 0,
    "Clinical engineering contact": 2,
    "Demo key": 0,
  },
  Device: {
    "Asset tag": 0,
    Serial: 0,
    Lot: 0,
    "Manufacture date": 4,
    Model: "Device Model",
    Department: "Department",
    "Location detail": 0,
    "Recall status": 10,
    "Active recall": 0,
    "Last PM date": 4,
    "Demo key": 0,
  },
} as const;
export const statuses = [
  "In service",
  "Sequestered",
  "Remediated",
  "Retired",
] as const;
type TypeName = keyof typeof definitions;
interface TypeConfig {
  id: string;
  attributes: Record<string, string>;
}
export interface AssetsConfig {
  workspaceId: string;
  schemaId: string;
  types: Record<TypeName, TypeConfig>;
}

export async function requireAssets() {
  const settings = await setting<AssetsConfig>("assets");
  if (!settings)
    throw new DomainError(
      "missing",
      "Create the Sequester equipment schema in setup first.",
    );
  return { config: settings, client: assetsClient(settings.workspaceId) };
}

export async function bootstrap(actor: string) {
  const workspaceId = await findWorkspace();
  const client = assetsClient(workspaceId);
  const existingSchema = async () =>
    (await client.schemas()).find((schema) => schema.objectSchemaKey === "SEQ");
  const schema =
    (await existingSchema()) ??
    (await audited({
      id: "assets:seq:" + workspaceId,
      actor,
      action: "Create Assets schema",
      target: "SEQ",
      create: true,
      apply: client.createSchema,
      reconcile: existingSchema,
    }));
  const objects = new Map(
    (await client.types(schema.id)).map((type) => [type.name, type]),
  );
  const types = {} as AssetsConfig["types"];
  const iconId = (await client.icons())[0]?.id;
  if (!iconId)
    throw new DomainError(
      "upstream",
      "Assets did not return a usable object type icon.",
    );
  for (const name of Object.keys(definitions) as TypeName[]) {
    const type =
      objects.get(name) ??
      (await audited({
        id: "assets:type:" + schema.id + ":" + name,
        actor,
        action: "Create Assets type",
        target: name,
        create: true,
        apply: () =>
          client.createType({
            name,
            objectSchemaId: Number(schema.id),
            iconId: Number(iconId),
          }),
        reconcile: async () =>
          (await client.types(schema.id)).find((item) => item.name === name),
      }));
    const current = await client.attributes(type.id);
    const label = current.find((attribute) => attribute.label);
    if (!label)
      throw new DomainError(
        "upstream",
        "Assets type " + name + " has no label attribute.",
      );
    const attributes: Record<string, string> = { Name: label.id };
    for (const [attribute, kind] of Object.entries(definitions[name])) {
      const ref =
        typeof kind === "string" ? types[kind as TypeName].id : undefined;
      const descriptor = {
        name: attribute,
        type: ref ? 1 : kind === 2 ? 2 : 0,
        ...(ref
          ? { referenceObjectTypeId: Number(ref), typeValue: ref }
          : kind !== 2
            ? { defaultTypeId: kind }
            : {}),
        ...(kind === 10 ? { options: statuses.join(",") } : {}),
        ...(attribute === "Asset tag" || attribute === "Demo key"
          ? { uniqueAttribute: true }
          : {}),
      };
      const saved =
        current.find((item) => item.name === attribute) ??
        (await audited({
          id: "assets:attribute:" + type.id + ":" + attribute,
          actor,
          action: "Create Assets attribute",
          target: name + "/" + attribute,
          create: true,
          after: descriptor,
          apply: () => client.createAttribute(type.id, descriptor),
          reconcile: async () =>
            (await client.attributes(type.id)).find(
              (item) => item.name === attribute,
            ),
        }));
      attributes[attribute] = saved.id;
    }
    types[name] = { id: type.id, attributes };
  }
  const config = { workspaceId, schemaId: schema.id, types };
  await saveSetting("assets", config);
  return { config, client };
}

export function assetBody(
  type: TypeConfig,
  values: Record<string, string>,
  includeEmpty = false,
) {
  return {
    objectTypeId: type.id,
    attributes: Object.entries(values)
      .filter(([, value]) => includeEmpty || value !== "")
      .map(([name, value]) => ({
        objectTypeAttributeId: type.attributes[name],
        objectAttributeValues: value ? [{ value }] : [],
      })),
  };
}
