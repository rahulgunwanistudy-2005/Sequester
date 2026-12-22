import { z } from "zod";
import type { Recall } from "../../shared/domain";
import { DomainError } from "../../shared/errors";

export const baseURL = "https://api.fda.gov/device/enforcement.json";
export const recallNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^Z-\d{1,6}-\d{4}$/);
const ymd = z.string().regex(/^\d{8}$/);
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const record = z.object({
  recall_number: recallNumber,
  event_id: z.union([z.string(), z.number()]).transform(String),
  classification: z.enum(["Class I", "Class II", "Class III"]),
  status: z.string(),
  recalling_firm: z.string(),
  product_description: z.string(),
  code_info: optionalText,
  more_code_info: optionalText,
  reason_for_recall: optionalText,
  report_date: ymd,
  recall_initiation_date: optionalText,
  distribution_pattern: optionalText,
  product_code: optionalText,
});
const envelope = z.object({
  meta: z.object({
    results: z.object({ total: z.number().int().nonnegative() }),
  }),
  results: z.array(z.unknown()),
});
export const isoDate = (value: string) =>
  /^\d{8}$/.test(value)
    ? value.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3")
    : "";
export const compactDate = (date: Date) =>
  date.toISOString().slice(0, 10).replace(/-/g, "");
export const daysAgo = (days: number) =>
  compactDate(new Date(Date.now() - days * 86_400_000));
export const sourceURL = (number: string) =>
  baseURL +
  "?" +
  new URLSearchParams({ search: 'recall_number:"' + number + '"' });

export function readRecall(raw: unknown): Recall {
  const row = record.parse(raw);
  return {
    number: row.recall_number,
    eventId: row.event_id,
    classification: row.classification,
    status: row.status,
    firm: row.recalling_firm,
    product: row.product_description,
    code: row.code_info,
    moreCode: row.more_code_info,
    reason: row.reason_for_recall,
    reportDate: isoDate(row.report_date),
    initiatedDate: isoDate(row.recall_initiation_date),
    distribution: row.distribution_pattern,
    productCode: row.product_code,
  };
}

type Fetch = (
  url: string,
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export function fdaClient(fetch: Fetch, apiKey?: string) {
  let nextRequest = 0;
  async function page(
    search: string,
    skip: number,
    limit: number,
    sort = "report_date:asc",
  ) {
    const params = new URLSearchParams({
      search,
      sort,
      skip: String(skip),
      limit: String(limit),
    });
    if (apiKey) params.set("api_key", apiKey);
    const now = Date.now();
    const scheduled = Math.max(now, nextRequest);
    nextRequest = scheduled + 300;
    if (scheduled > now)
      await new Promise((resolve) => setTimeout(resolve, scheduled - now));
    let response;
    try {
      response = await fetch(baseURL + "?" + params);
    } catch {
      throw new DomainError(
        "upstream",
        "openFDA is unreachable. Cached notices remain available.",
      );
    }
    if (response.status === 404) return { total: 0, count: 0, records: [] };
    if (!response.ok)
      throw new DomainError(
        response.status === 429 ? "rate-limit" : "upstream",
        "openFDA returned HTTP " +
          response.status +
          ". Cached notices remain available.",
      );
    const decoded = envelope.safeParse(await response.json());
    if (!decoded.success)
      throw new DomainError(
        "upstream",
        "openFDA returned an unexpected response.",
      );
    const { results, meta } = decoded.data;
    const records = results.map((raw) => ({ raw, recall: readRecall(raw) }));
    return { total: meta.results.total, count: results.length, records };
  }
  return {
    page,
    async lookup(number: string) {
      const normalized = recallNumber.parse(number);
      const data = await page('recall_number:"' + normalized + '"', 0, 10);
      return data.records.find(({ recall }) => recall.number === normalized);
    },
  };
}
