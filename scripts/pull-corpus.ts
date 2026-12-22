import { writeFileSync } from "node:fs";
import { fdaClient } from "../src/services/fda/client";

const from = process.argv[2] ?? "20241221";
const to = process.argv[3] ?? "20261220";
const out = process.argv[4] ?? "corpus/captured.jsonl";
if (!/^\d{8}$/.test(from) || !/^\d{8}$/.test(to) || from > to)
  throw new Error("Use an inclusive YYYYMMDD date range.");
const fields = [
  "recall_number",
  "event_id",
  "classification",
  "status",
  "recalling_firm",
  "product_description",
  "code_info",
  "more_code_info",
  "reason_for_recall",
  "report_date",
  "recall_initiation_date",
  "distribution_pattern",
  "product_code",
];
const client = fdaClient(fetch, process.env.OPENFDA_API_KEY);
async function capture() {
  const captured = new Map<string, unknown>();
  for (let skip = 0; captured.size < 1500; skip += 500) {
    const page = await client.page(
      `report_date:[${from} TO ${to}]`,
      skip,
      500,
      "report_date:desc",
    );
    for (const { recall, raw } of page.records) {
      if (captured.size >= 1500) break;
      captured.set(
        recall.number,
        Object.fromEntries(
          Object.entries(raw as object).filter(([key]) => fields.includes(key)),
        ),
      );
    }
    if (page.count < 500) break;
  }
  writeFileSync(
    out,
    [...captured.values()].map((row) => JSON.stringify(row)).join("\n") + "\n",
    { flag: "wx" },
  );
  process.stdout.write(
    "Captured " + captured.size + " public notices in " + out + "\n",
  );
}
capture().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
