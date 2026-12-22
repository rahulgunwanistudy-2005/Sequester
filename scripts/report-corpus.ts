import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { parseRecall, parserVersion } from "../src/services/parser/parse";
import { readRecall } from "../src/services/fda/client";
import type {
  CodeSpec,
  DateRange,
  IdentifierRule,
  ScopeRestriction,
} from "../src/shared/domain";

type Fields = Pick<
  CodeSpec,
  "models" | "lots" | "serials" | "allUnits" | "confidence"
> & {
  udiDIs: string[];
  manufactureDates?: DateRange[];
  expiryDates?: DateRange[];
  distributionDates?: DateRange[];
  restrictions?: Pick<ScopeRestriction, "kind" | "lot">[];
};
interface Label {
  number: string;
  split:
    | "template"
    | "evaluation"
    | "validation"
    | "holdout"
    | "fresh"
    | "final"
    | "unseen";
  expected: Fields;
}

const readRows = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => readRecall(JSON.parse(line)));
const readLabels = (path: string) =>
  JSON.parse(readFileSync(path, "utf8")) as Label[];
const raw = readRows("corpus/raw.jsonl");
const validation = readRows("corpus/validation.jsonl");
const holdout = readRows("corpus/holdout.jsonl");
const firstEvents = readRows("corpus/fresh-events.jsonl");
const finalEvents = readRows("corpus/final-events.jsonl");
const unseenEvents = readRows("corpus/unseen-events.jsonl");
const freshLabels = readLabels("corpus/fresh-labels.json");
const finalLabels = readLabels("corpus/final-labels.json");
const unseenLabels = readLabels("corpus/unseen-labels.json");
const labelled = [
  ...readLabels("corpus/labelled.json"),
  ...readLabels("corpus/validation-labels.json"),
  ...readLabels("corpus/holdout-labels.json"),
  ...freshLabels,
  ...finalLabels,
  ...unseenLabels,
];
const devEvents = new Set(raw.map(({ eventId }) => eventId));
const newEvents = [
  ...validation,
  ...holdout,
  ...firstEvents,
  ...finalEvents,
  ...unseenEvents,
];
if (
  new Set(newEvents.map(({ eventId }) => eventId)).size !== newEvents.length ||
  newEvents.some(({ eventId }) => !eventId || devEvents.has(eventId))
) {
  throw new Error(
    "Validation must use unique recall events absent from the development corpus.",
  );
}
for (const [split, references, records] of [
  ["fresh", freshLabels, firstEvents],
  ["final", finalLabels, finalEvents],
  ["unseen", unseenLabels, unseenEvents],
] as const) {
  const numbers = new Set(records.map(({ number }) => number));
  if (
    !references.length ||
    new Set(references.map(({ number }) => number)).size !==
      references.length ||
    references.some(
      (label) => label.split !== split || !numbers.has(label.number),
    )
  )
    throw new Error("Invalid manual reference in split " + split);
}

const started = performance.now();
const parsed = new Map(
  [...raw, ...newEvents].map((recall) => [recall.number, parseRecall(recall)]),
);
const elapsed = performance.now() - started;
const percentage = (count: number, total: number) =>
  total ? ((100 * count) / total).toFixed(1) + "%" : "—";
const print = (line: string) => process.stdout.write(line + "\n");
const rules = (value: IdentifierRule[]) =>
  value.flatMap((rule) =>
    rule.kind === "list" ? rule.values : [JSON.stringify(rule)],
  );
const dates = (value: DateRange[] | undefined) =>
  value?.map(({ from, to }) => from + "/" + to) ?? [];
const fields = {
  model: (value: Fields) => value.models,
  di: (value: Fields) => value.udiDIs,
  lot: (value: Fields) => rules(value.lots),
  serial: (value: Fields) => rules(value.serials),
  manufacture: (value: Fields) => dates(value.manufactureDates),
  expiry: (value: Fields) => dates(value.expiryDates),
  distribution: (value: Fields) => dates(value.distributionDates),
  restriction: (value: Fields) =>
    value.restrictions?.map(({ kind, lot }) => kind + (lot ? ":" + lot : "")) ??
    [],
  allUnits: (value: Fields) => (value.allUnits ? ["yes"] : []),
};
function showCoverage(group: CodeSpec[]) {
  for (const name of ["full", "partial", "unparsed"] as const) {
    const count = group.filter((spec) => spec.confidence === name).length;
    print(
      `${name}: ${percentage(count, group.length)} (${count}/${group.length})`,
    );
  }
}
function specFor(number: string) {
  const item = parsed.get(number);
  if (!item) throw new Error("Label missing from corpus: " + number);
  return item;
}
print(
  `Parser v${parserVersion}. Parsed ${parsed.size} captured notices in ${elapsed.toFixed(0)} ms.`,
);
print("Development corpus (" + raw.length + ")");
showCoverage(raw.map((recall) => specFor(recall.number)));
for (const [name, records] of [
  ["March–June coverage (development rerun)", firstEvents],
  ["July–October coverage (development rerun)", finalEvents],
  ["November 2024–February 2025 coverage (unseen)", unseenEvents],
] as const) {
  print("\n" + name + " (" + records.length + ")");
  showCoverage(records.map(({ number }) => specFor(number)));
}
for (const split of [
  "template",
  "evaluation",
  "validation",
  "holdout",
  "fresh",
  "final",
  "unseen",
] as const) {
  const group = labelled.filter((label) => label.split === split);
  print("\n" + split + " (" + group.length + ")");
  showCoverage(group.map(({ number }) => specFor(number)));
  const actual = group.map(({ number, expected }) => {
    const spec = specFor(number);
    const predicted: Fields = {
      ...spec,
      udiDIs: [...spec.udiDIs.map((di) => di.gtin), ...(spec.hibcDIs ?? [])],
      manufactureDates:
        spec.scopes?.flatMap((scope) => scope.manufactureDates ?? []) ??
        (spec.mfgDateRange ? [spec.mfgDateRange] : []),
      expiryDates:
        spec.scopes?.flatMap((scope) => scope.expiryDates ?? []) ??
        (spec.expiryDateRange ? [spec.expiryDateRange] : []),
      distributionDates: spec.scopes?.flatMap(
        (scope) => scope.distributionDates ?? [],
      ),
      restrictions: spec.scopes?.flatMap((scope) => scope.restrictions ?? []),
    };
    return { expected, predicted };
  });
  const hasDateLabels = split !== "template" && split !== "evaluation";
  const scoredFields = Object.entries(fields).filter(
    ([field]) =>
      (split === "final" || split === "unseen" || field !== "distribution") &&
      (split === "fresh" ||
        split === "final" ||
        split === "unseen" ||
        field !== "restriction") &&
      (hasDateLabels || (field !== "manufacture" && field !== "expiry")),
  );
  if (hasDateLabels) {
    const claimed = actual.filter(
      ({ predicted }) => predicted.confidence === "full",
    );
    const supported = claimed.filter(
      ({ expected }) => expected.confidence === "full",
    ).length;
    const referenceFull = actual.filter(
      ({ expected }) => expected.confidence === "full",
    ).length;
    print(
      `Manual support for full classifications: ${percentage(supported, claimed.length)} (${supported}/${claimed.length})`,
    );
    print(
      `Recall on manually full notices: ${percentage(supported, referenceFull)} (${supported}/${referenceFull})`,
    );
    const exactSet = (a: string[], b: string[]) =>
      a.every((value) => b.includes(value)) &&
      b.every((value) => a.includes(value));
    const correct = claimed.filter(
      ({ expected, predicted }) =>
        expected.confidence === "full" &&
        scoredFields.every(([, extract]) =>
          exactSet(extract(expected), extract(predicted)),
        ),
    ).length;
    print(
      `Manually supported full classifications with all scored fields equal: ${percentage(correct, claimed.length)} (${correct}/${claimed.length})`,
    );
    print(
      `Share of all notices fully read with all scored fields equal: ${percentage(correct, group.length)} (${correct}/${group.length})`,
    );
  }
  for (const [field, extract] of scoredFields) {
    let correct = 0,
      reported = 0,
      expected = 0;
    for (const label of actual) {
      const facts = new Set(extract(label.expected));
      const guesses = new Set(extract(label.predicted));
      reported += guesses.size;
      expected += facts.size;
      for (const guess of guesses) if (facts.has(guess)) correct++;
    }
    print(
      field +
        " precision " +
        percentage(correct, reported) +
        ", recall " +
        percentage(correct, expected) +
        " (" +
        correct +
        "/" +
        reported +
        " predicted, " +
        expected +
        " reference)",
    );
  }
}
