import { performance } from "node:perf_hooks";
import { prepareMatch } from "../src/services/matcher/match";
import { parseRecall } from "../src/services/parser/parse";
import type { Device } from "../src/shared/domain";

const spec = parseRecall({
  product: "Test infusion pump Model Number: OP200",
  code: "Lot Numbers: L0000 through L0999",
  moreCode: "",
});
const matcher = prepareMatch(spec, {
  firm: "Test Medical",
  product: "Test infusion pump",
  productCode: "",
});
const devices: Device[] = Array.from({ length: 5000 }, (_, i) => ({
  id: String(i),
  assetTag: "DEVICE-" + i,
  model: i % 2 === 0 ? "OP200" : "OTHER",
  lot: "L" + String(i % 2000).padStart(4, "0"),
  serial: "SER-" + i,
  mfgDate: "",
  di: "",
  packagingDIs: [],
  manufacturer: i % 5 === 0 ? "Test Medical LLC" : "Other",
  manufacturerAliases: [],
  family: "infusion-pump",
  departmentId: "1",
  department: "ICU",
  assignee: "",
  location: "",
  status: "In service",
  activeRecalls: [],
  updatedAt: "",
}));
const samples: number[] = [];
let matches = 0;
for (let run = 0; run < 21; run++) {
  const at = performance.now();
  matches = 0;
  for (const device of devices) if (matcher.match(device)) matches++;
  if (run) samples.push(performance.now() - at);
}
samples.sort((a, b) => a - b);
const p50 = samples[9]!;
const p95 = samples[18]!;
process.stdout.write(
  `5,000 devices, ${matches} emitted evidence results, 20 samples\nMedian ${p50.toFixed(2)} ms · p95 ${p95.toFixed(2)} ms (in-memory, excludes Forge SQL and API)\n`,
);
