import { setting, saveSetting } from "../../db/sql";
import { DomainError } from "../../shared/errors";
import { audited } from "../audit/ledger";
import { assetsClient, findWorkspace } from "./client";

const definitions = {
  Manufacturer: { "Normalised name": 0, Aliases: 0, "Demo key": 0 },
  "Device Model": {
    Manufacturer: "Manufacturer",
    "Model number": 0,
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

export async function hasAssetsAccess(config: AssetsConfig) {
  try {
    // Without a role Assets can answer with an empty list instead of a 403.
    const types = await assetsClient(config.workspaceId).types(config.schemaId);
    return types.some(({ id }) => id === config.types.Device.id);
  } catch (error) {
    if (
      error instanceof DomainError &&
      ["permission", "missing"].includes(error.code)
    )
      return false;
    throw error;
  }
}

/**
 * Apps hold no Assets role until an admin grants one, so the signed-in admin
 * creates the schema. Returns false when the invocation runs short of time;
 * calling again resumes from the audit ledger.
 */
export async function bootstrap(actor: string, deadline: number) {
  const workspaceId = await findWorkspace();
  const client = assetsClient(workspaceId, true);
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
  const icons = await client.icons();
  const iconId = (
    icons.find(({ name }) => /medical|hospital|health/i.test(name)) ?? icons[0]
  )?.id;
  if (!iconId)
    throw new DomainError(
      "upstream",
      "Assets did not return a usable object type icon.",
    );
  const referenceTypes = await client.referenceTypes();
  const referenceId = (
    referenceTypes.find(({ name }) => /^(reference|link)$/i.test(name)) ??
    referenceTypes[0]
  )?.id;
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
            iconId,
          }),
        reconcile: async () =>
          (await client.types(schema.id)).find((item) => item.name === name),
      }));
    if (Date.now() > deadline) return false;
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
          ? { typeValue: ref, additionalValue: referenceId }
          : kind !== 2
            ? { defaultTypeId: kind }
            : {}),
        ...(kind === 10 ? { options: statuses.join(",") } : {}),
        ...(attribute === "Asset tag" || attribute === "Demo key"
          ? { uniqueAttribute: true }
          : {}),
      };
      const known = current.find((item) => item.name === attribute);
      if (!known && Date.now() > deadline) return false;
      const saved =
        known ??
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
  return true;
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
