import { z } from "zod";
import { jira } from "../atlassian";
import { DomainError } from "../../shared/errors";

export const id = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d+$/));
const tag = z.object({ id, name: z.string() });
export const assetSchema = tag.extend({ objectSchemaKey: z.string() });
const assetType = tag;
const assetAttribute = tag.extend({ label: z.boolean().optional() });
const attributeValue = z.object({
  value: z.union([z.string(), z.number(), z.boolean()]).nullish(),
  displayValue: z.union([z.string(), z.number()]).nullish(),
  referencedObject: z
    .object({ id, objectKey: z.string().optional() })
    .nullish(),
  user: z
    .object({ key: z.string().optional(), accountId: z.string().optional() })
    .nullish(),
});
const assetObject = z.object({
  id,
  objectKey: z.string(),
  label: z.string(),
  updated: z.string().optional(),
  attributes: z
    .array(
      z.object({
        objectTypeAttributeId: id,
        objectAttributeValues: z.array(attributeValue).default([]),
      }),
    )
    .default([]),
});
export type AssetObject = z.infer<typeof assetObject>;
const aqlResult = z
  .object({
    values: z.array(assetObject).optional(),
    objectEntries: z.array(assetObject).optional(),
    isLast: z.boolean().optional(),
    last: z.boolean().optional(),
    hasMoreResults: z.boolean().optional(),
    total: z.number().int().nonnegative().optional(),
  })
  .refine((page) => !!(page.values ?? page.objectEntries));
const workspace = z.string().regex(/^[a-f0-9-]{32,36}$/i);
const workspaces = z.object({
  values: z.array(z.object({ workspaceId: workspace })),
});

export async function findWorkspace() {
  const { values } = await jira(
    "/rest/servicedeskapi/assets/workspace",
    workspaces,
  );
  if (!values[0])
    throw new DomainError("missing", "No JSM Assets workspace was found.");
  return values[0].workspaceId;
}

export function assetsClient(workspaceId: string, user = false) {
  const prefix =
    "/jsm/assets/workspace/" + workspace.parse(workspaceId) + "/v1";
  const call = <T>(
    path: string,
    schema: z.ZodType<T>,
    method?: string,
    body?: unknown,
  ) => jira(prefix + path, schema, { assets: true, user, method, body });
  return {
    schemas: async () =>
      (
        await call(
          "/objectschema/list?maxResults=100",
          z.object({ values: z.array(assetSchema) }),
        )
      ).values,
    createSchema: () =>
      call("/objectschema/create", assetSchema, "POST", {
        name: "Sequester – Medical Equipment",
        objectSchemaKey: "SEQ",
        description: "Recall tracking for medical equipment",
      }),
    icons: () =>
      call(
        "/icon/global",
        z.array(z.object({ id: z.coerce.string(), name: z.string() })),
      ),
    referenceTypes: () =>
      call(
        "/config/referencetype",
        z.array(z.object({ id: z.coerce.string(), name: z.string() })),
      ),
    types: (schemaId: string) =>
      call(
        "/objectschema/" + id.parse(schemaId) + "/objecttypes/flat",
        z.array(assetType),
      ),
    createType: (body: unknown) =>
      call("/objecttype/create", assetType, "POST", body),
    attributes: (typeId: string) =>
      call(
        "/objecttype/" + id.parse(typeId) + "/attributes",
        z.array(assetAttribute),
      ),
    createAttribute: (typeId: string, body: unknown) =>
      call(
        "/objecttypeattribute/" + id.parse(typeId),
        assetAttribute,
        "POST",
        body,
      ),
    object: (objectId: string) =>
      call("/object/" + id.parse(objectId), assetObject),
    create: (body: unknown) =>
      call("/object/create", assetObject, "POST", body),
    update: (objectId: string, body: unknown) =>
      call("/object/" + id.parse(objectId), assetObject, "PUT", body),
    remove: (objectId: string) =>
      call("/object/" + id.parse(objectId), z.undefined(), "DELETE"),
    async *query(qlQuery: string) {
      const limit = 100;
      for (let startAt = 0; ;) {
        const result = await call(
          "/object/aql?startAt=" +
            startAt +
            "&maxResults=" +
            limit +
            "&includeAttributes=true",
          aqlResult,
          "POST",
          { qlQuery },
        );
        const objects = result.values ?? result.objectEntries ?? [];
        if (objects.length) yield objects;
        startAt += objects.length;
        // Assets can report hasMoreResults: false on the first of several pages.
        const last = result.isLast ?? result.last;
        const more =
          result.total !== undefined
            ? startAt < result.total
            : last !== undefined
              ? !last
              : (result.hasMoreResults ?? objects.length === limit);
        if (more && !objects.length)
          throw new DomainError(
            "upstream",
            "Assets returned an incomplete object list. Try again.",
          );
        if (!more) break;
      }
    },
  };
}

export type Assets = ReturnType<typeof assetsClient>;
export const quoteAql = (value: string) =>
  '"' + value.replace(/[\\"]/g, "\\$&") + '"';

export function getValue(object: AssetObject, attrId: string): string {
  const value = object.attributes.find(
    (attribute) => attribute.objectTypeAttributeId === attrId,
  )?.objectAttributeValues[0];
  return String(
    value?.referencedObject?.id ??
      value?.user?.accountId ??
      value?.user?.key ??
      value?.value ??
      value?.displayValue ??
      "",
  );
}
