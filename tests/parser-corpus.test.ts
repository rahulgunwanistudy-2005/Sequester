import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CodeSpec, Device } from "../src/shared/domain";
import { readRecall } from "../src/services/fda/client";
import { readHibc } from "../src/services/gs1/hibc";
import { prepareMatch } from "../src/services/matcher/match";
import { readDateScope } from "../src/services/parser/dates";
import { parseRecall } from "../src/services/parser/parse";
import { readingPreview } from "../src/resolvers/reading-preview";
import { diRead, listRead, modelRead } from "../src/services/parser/values";

const records = readFileSync("corpus/raw.jsonl", "utf8")
  .trim()
  .split("\n")
  .map((line) => readRecall(JSON.parse(line)));
const corpus = new Map(records.map((row) => [row.number, row]));
const read = (code: string, product = "", moreCode = "") =>
  parseRecall({ code, product, moreCode });
const sample = (number: string) => corpus.get(number)!;
const device: Device = {
  id: "1",
  assetTag: "EQ-010",
  model: "",
  serial: "",
  lot: "",
  mfgDate: "",
  di: "",
  packagingDIs: [],
  manufacturer: "Example",
  manufacturerAliases: [],
  departmentId: "1",
  department: "ICU",
  family: "",
  assignee: "",
  location: "",
  status: "In service",
  activeRecalls: [],
  updatedAt: "",
};
const source = { firm: "Example", product: "Infusion pump", productCode: "" };

describe("FDA corpus regression", () => {
  it("keeps all source offsets valid and gives each fully read clause identity and scope", () => {
    let full = 0;
    for (const recall of records) {
      const spec = parseRecall(recall);
      for (const { start, end, source } of [...spec.spans, ...spec.unparsed]) {
        if (!(start >= 0 && end > start && end <= recall[source].length)) {
          throw new Error(recall.number + " has an invalid source offset");
        }
      }
      if (spec.confidence !== "full") continue;
      full++;
      if (
        spec.unparsed.length ||
        spec.scopes?.some(
          (scope) =>
            !(
              scope.models.length ||
              scope.udiDIs.length ||
              scope.hibcDIs?.length
            ) ||
            !(
              scope.allUnits ||
              scope.lots.length ||
              scope.serials.length ||
              scope.manufactureDates?.length ||
              scope.expiryDates?.length ||
              scope.software?.length ||
              scope.restrictions?.length ||
              scope.distributionDates?.length
            ),
        )
      )
        throw new Error(recall.number + " has an incomplete scope");
    }
    expect(full).toBeGreaterThanOrEqual(850);
  });

  it("relates real convenience-kit lots and DIs to the model listed in their own row", () => {
    const recall = sample("Z-3123-2026");
    const spec = parseRecall(recall);
    expect(spec.confidence).toBe("full");
    expect(spec.scopes).toMatchObject([
      { models: ["DYKM1414"], lots: [{ kind: "list", values: ["24HBS933"] }] },
      {
        models: ["DYNJ38145F"],
        lots: [{ kind: "list", values: ["24HBT600"] }],
      },
    ]);
    const match = prepareMatch(spec, recall).match;
    const local = {
      ...device,
      manufacturer: recall.firm,
      model: "DYKM1414",
      di: "10889942481293",
    };
    expect(match({ ...local, lot: "24HBS933" })?.tier).toBe("exact");
    expect(match({ ...local, lot: "24HBT600" })?.tier).toBe("excluded");
  });

  it("reads slash-delimited product rows and the date paired with its lot", () => {
    const source = sample("Z-3107-2026");
    const spec = parseRecall(source);
    expect(spec.confidence).toBe("full");
    expect(
      spec.scopes?.find((scope) => scope.models.includes("59553")),
    ).toMatchObject({
      expiryDates: [{ from: "2026-09-01", to: "2026-09-01" }],
      lots: [{ kind: "list", values: ["330274"] }],
    });
    const bad = read(
      "REF/UDI-DI/Lot(Expiration): REF920/00885914010549/LOT120(bad), LOT121(1/1/2028); unread line",
    );
    expect(bad.confidence).toBe("partial");
    expect(bad.unparsed).not.toHaveLength(0);
  });

  it("preserves GS1 continuation offsets without retaining megabytes of UI markup", () => {
    const recall = sample("Z-0361-2027");
    expect(recall.moreCode.length).toBeGreaterThan(100_000);
    const spec = parseRecall(recall);
    expect(spec.serials.length + spec.lots.length).toBeGreaterThan(0);
    const view = readingPreview(recall, spec);
    expect(view.excerpted).toBe(true);
    expect(view.recall.moreCode.length).toBeLessThan(recall.moreCode.length);
    expect(JSON.stringify(view).length).toBeLessThan(200_000);
    expect(view.spec.confidence).toBe(spec.confidence);
    expect(
      readingPreview(sample("Z-3123-2026"), parseRecall(sample("Z-3123-2026")))
        .excerpted,
    ).toBe(false);
  });

  it("joins a split identifier only when neighboring identifiers corroborate the split", () => {
    const padding = " ".repeat(
      32_600 - "Model: P123; Serial Numbers: AB1100 AB11".length,
    );
    const code = "Model: P123; Serial Numbers:" + padding + " AB1100 AB11";
    const spec = read(code, "", "01 AB1102");
    expect(spec.confidence).toBe("full");
    expect(spec.serials).toEqual([
      { kind: "list", values: ["AB1100", "AB1101", "AB1102"] },
    ]);
    expect(spec.spans.some((span) => span.source === "moreCode")).toBe(true);
    expect(read(code, "", "1 A11").confidence).toBe("partial");
  });
});

describe("scope safeguards", () => {
  it("matches numeric lot and serial bounds with their stated inclusivity", () => {
    const local = { ...device, model: "P123", lot: "520214", serial: "10003" };
    const match = prepareMatch(
      read(
        "Model: P123; Batch: all batches with numbers below 520215; Serial Numbers: on or after 10003",
      ),
      source,
    ).match;
    expect(match(local)?.tier).toBe("exact");
    expect(match({ ...local, lot: "520215" })?.tier).toBe("excluded");
    expect(match({ ...local, lot: "0520214" })?.tier).toBe("excluded");
    expect(match({ ...local, serial: "10002" })?.tier).toBe("excluded");
    expect(read("Model: P123; Lot Number: through 520215").lots).toEqual([
      { kind: "bound", operator: "lte", value: "520215" },
    ]);
    expect(read("Model: P123; Lot Number: greater than 520215").lots).toEqual([
      { kind: "bound", operator: "gt", value: "520215" },
    ]);
  });

  it("preserves eligibility conditions that inventory cannot establish", () => {
    const local = { ...device, model: "P123", lot: "L01" };
    for (const [wording, kind] of [
      ["All non-expired batches", "expiry-status"],
      ["All lots until the IFU update has been implemented", "labeling"],
      ["RFID Tags: RA600, RA601", "inventory-identifier"],
      ["Lot/ Serial Number(s): L01", "inventory-identifier"],
      [
        "All lots produced from January 13, 2025, through lot L02 on January 13, 2026",
        "batch-cutoff",
      ],
    ]) {
      const spec = read("Model: P123; " + wording);
      expect(spec.confidence, wording).toBe("full");
      expect(spec.allUnits).toBe(false);
      expect(spec.scopes?.[0]?.restrictions).toMatchObject([{ kind }]);
      const match = prepareMatch(spec, source).match({
        ...local,
        mfgDate: "2025-04-12",
      });
      expect(match?.tier, wording).toBe("probable");
      expect(match?.evidence.some(({ role }) => role === "restriction")).toBe(
        true,
      );
    }
    expect(
      read("Model: P123; All lots until management confirms scope").confidence,
    ).toBe("partial");
  });

  it("keeps a market-only lot separate from unrestricted lots", () => {
    const local = { ...device, model: "P123", lot: "L01" };
    const spec = read("Model: P123; Lot Numbers: L01, L02 (OUS only)");
    expect(spec.confidence).toBe("full");
    const match = prepareMatch(spec, source).match;
    expect(match(local)?.tier).toBe("exact");
    expect(match({ ...local, lot: "L02" })?.tier).toBe("probable");
    expect(match({ ...local, lot: "" })?.tier).toBe("probable");
    expect(
      prepareMatch(read("Model Number (OUS): P123; Lot: L01"), source).match(
        local,
      )?.tier,
    ).toBe("probable");
  });

  it("preserves the model, DI, lot and expiry association in compact tables", () => {
    const spec = read(
      "Model-UDI-DI/Lot(Expiration): P123-00885914010549/L01(04/30/27). P124/10889950001926/L02(05/31/2028)",
    );
    expect(spec.confidence).toBe("full");
    expect(spec.scopes).toMatchObject([
      {
        models: ["P123"],
        lots: [{ values: ["L01"] }],
        expiryDates: [{ from: "2027-04-30", to: "2027-04-30" }],
      },
      {
        models: ["P124"],
        lots: [{ values: ["L02"] }],
        expiryDates: [{ from: "2028-05-31", to: "2028-05-31" }],
      },
    ]);
    const match = prepareMatch(spec, source).match;
    expect(match({ ...device, model: "P123", lot: "L02" })?.tier).toBe(
      "excluded",
    );
    expect(match({ ...device, model: "P124", lot: "L02" })?.tier).toBe(
      "probable",
    );
  });

  it("keeps serial tables and all-units model/DI lists in their own rows", () => {
    const rows = read(
      "REF/UDI-DI/Serial Numbers: P123/00885914010549/S01,S02; P124/10889950001926/S03",
    );
    expect(rows.confidence).toBe("full");
    const match = prepareMatch(rows, source).match;
    expect(match({ ...device, model: "P123", serial: "S02" })?.tier).toBe(
      "exact",
    );
    expect(match({ ...device, model: "P123", serial: "S03" })?.tier).toBe(
      "excluded",
    );

    const all = read(
      "All Lots/ UDI: P123 - 00885914010549 P124-10889950001926",
    );
    expect(all.confidence).toBe("full");
    expect(
      all.scopes?.map((row) => [row.models[0], row.udiDIs[0]?.gtin]),
    ).toEqual([
      ["P123", "00885914010549"],
      ["P124", "10889950001926"],
    ]);
    expect(
      read(
        "All Lots/ UDI: P123 - 00885914010549 P124-10889950001926 except revised units",
      ).confidence,
    ).toBe("partial");
  });

  it("retains software and labeling restrictions when reading table rows", () => {
    const versions = read(
      "REF/UDI-DI(GTIN)/Software Version: P123/00885914010549/2.4; P124/1.2.3.23",
    );
    expect(versions.confidence).toBe("full");
    expect(versions.scopes).toMatchObject([
      { models: ["P123"], software: ["2.4"] },
      { models: ["P124"], software: ["1.2.3.23"] },
    ]);
    const labelled = read("Model: P123; IFU: IU-01087 Rev. B; Lot: 24100082");
    expect(labelled.scopes?.[0]?.restrictions).toMatchObject([
      { kind: "labeling" },
    ]);
    expect(
      prepareMatch(labelled, source).match({
        ...device,
        model: "P123",
        lot: "24100082",
      })?.tier,
    ).toBe("probable");
  });

  it("validates a serial placeholder against the explicit first, last, and count", () => {
    const prefix = "Model: P123; Serial Numbers: P230274-1XX (XX represents ";
    const spec = read(prefix + "23 parts in sequential order from 101-123)");
    const match = prepareMatch(spec, source).match;
    expect(
      match({ ...device, model: "P123", serial: "P230274-123" })?.tier,
    ).toBe("exact");
    expect(
      match({ ...device, model: "P123", serial: "P230274-124" })?.tier,
    ).toBe("excluded");
    expect(
      read(prefix + "23 parts in sequential order from 101-128)").confidence,
    ).toBe("partial");
  });

  it("does not turn qualifiers or an unverified software version into exact matches", () => {
    const incomplete = read("Model: P123; All lots except 0533");
    expect(incomplete.allUnits).toBe(false);
    const local = {
      ...device,
      model: "P123",
      serial: "300174",
      mfgDate: "2025-03-01",
    };
    const spec = read(
      "Model: P123; Serial Numbers/Software: 300174/R001.19.5.18, 304006/R001.18.1",
    );
    expect(spec.confidence).toBe("full");
    const match = prepareMatch(spec, source).match(local);
    expect(match?.tier).toBe("probable");
    expect(
      match?.evidence.some(({ message }) =>
        message.includes("software version"),
      ),
    ).toBe(true);
    expect(
      prepareMatch(
        read("Model: P123; All units; Date: check bulletin"),
        source,
      ).match(local)?.tier,
    ).toBe("probable");
  });

  it("keeps a product-description software release and software key from being treated as exact", () => {
    const recall = readRecall(
      readFileSync("corpus/holdout.jsonl", "utf8")
        .split("\n")
        .filter(Boolean)
        .map((row) => JSON.parse(row))
        .find((row) => row.recall_number === "Z-2284-2026"),
    );
    const spec = parseRecall(recall);
    expect(spec.confidence).toBe("partial");
    expect(
      spec.unparsed.some(
        (span) =>
          span.source === "product" &&
          recall.product.slice(span.start, span.end).includes("Software key"),
      ),
    ).toBe(true);
    expect(
      prepareMatch(spec, recall).match({
        ...device,
        di: "00884838099203",
        serial: "108",
      })?.tier,
    ).toBe("probable");
  });

  it("checks all fields in a clause and keeps shared DIs from crossing model rows", () => {
    const notice = read(
      "Model: P123; UDI: 00885914010549; Lot: L01; Serial: SN012; Model: P124; UDI: 00885914010549; Lot: L02; Serial: SN013",
    );
    const match = prepareMatch(notice, source).match;
    const local = {
      ...device,
      model: "P123",
      di: "00885914010549",
      lot: "L01",
      serial: "SN012",
    };
    expect(match(local)?.tier).toBe("exact");
    expect(match({ ...local, lot: "L02", serial: "SN013" })?.tier).toBe(
      "excluded",
    );
    expect(match({ ...local, serial: "SN013" })?.tier).toBe("excluded");
    expect(match({ ...local, model: "" })?.tier).toBe("probable");
  });

  it("checks model versus DI, package level and family without bypassing limits", () => {
    const notice = read("UDI: 10889950001926; Model: P123; Lot: L01");
    const match = prepareMatch(notice, source).match;
    const local = { ...device, model: "P123", lot: "L01" };
    expect(match({ ...local, di: "00885914010549" })?.tier).toBe("probable");
    expect(match({ ...local, status: "Retired" })?.tier).toBe("excluded");
    expect(match({ ...device, family: "infusion-pump" })?.tier).toBe(
      "possible",
    );
    expect(match({ ...device, family: "" })).toBeUndefined();
    expect(
      prepareMatch(
        { ...notice, scopes: [{ ...notice.scopes![0]!, models: ["OTHER"] }] },
        source,
      ).match(local)?.tier,
    ).toBe("probable");
    const legacy: CodeSpec = { ...notice, scopes: undefined };
    expect(prepareMatch(legacy, source).match(local)?.tier).toBe("exact");
  });

  it("supports one-sided manufacture bounds and reviews unverifiable distribution dates", () => {
    const local = { ...device, model: "P123", mfgDate: "2025-10-20" };
    const match = (text: string) =>
      prepareMatch(read(text), source).match(local);
    expect(match("Model: P123; Manufactured through 10/2025")?.tier).toBe(
      "exact",
    );
    expect(
      match("Model: P123; Manufactured on or after November 2025")?.tier,
    ).toBe("excluded");
    expect(
      match(
        "Model: P123; All lots distributed between January 19, 2024 and January 19, 2026",
      )?.tier,
    ).toBe("probable");
    expect(readDateScope("2027-13-01")).toBeUndefined();
    expect(readDateScope("from August 2025")).toMatchObject({
      value: { from: "2025-08-01", to: "" },
    });
    expect(readDateScope("February 2024 onwards")).toMatchObject({
      value: { from: "2024-02-01", to: "" },
    });
    expect(readDateScope("before 3/2025")).toMatchObject({
      value: { from: "", to: "2025-02-28" },
    });
    expect(readDateScope("after 3/2025")).toMatchObject({
      value: { from: "2025-04-01", to: "" },
    });
    expect(readDateScope("240200", true)).toMatchObject({
      value: { from: "2024-02-29", to: "2024-02-29" },
    });
    expect(readDateScope("2413", true)).toBeUndefined();
  });

  it("validates HIBC printed symbols and recognizes FDA-style HIBC DIs", () => {
    const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";
    const full = "+B098AMS13975A0";
    const correct =
      alphabet[
        [...full].reduce((sum, ch) => sum + alphabet.indexOf(ch), 0) %
          alphabet.length
      ]!;
    expect(readHibc(full + correct)).toBe("B098AMS13975A0");
    expect(readHibc(full + (correct === "Z" ? "0" : "Z"))).toBeUndefined();
    expect(readHibc("+invalid")).toBeUndefined();
    expect(readHibc("B098AMS13975A0")).toBe("B098AMS13975A0");
    const spec = read(
      "Part Number AMS13975A; UDI/DI B098AMS13975A0; Lot: 230376",
    );
    expect(spec.hibcDIs).toEqual(["B098AMS13975A0"]);
    expect(
      prepareMatch(spec, source).match({
        ...device,
        di: full + correct,
        lot: "230376",
      })?.tier,
    ).toBe("exact");
    expect(
      diRead(full + (correct === "Z" ? "0" : "Z")).unread,
    ).not.toHaveLength(0);
  });

  it("keeps printed lot literals intact and declines date or quantity lookalikes", () => {
    expect(listRead("70-054952", true, "lot").items[0]?.value).toEqual({
      kind: "list",
      values: ["70-054952"],
    });
    expect(listRead("1658438 7/31/2026", true, "lot")).toMatchObject({
      items: [{ value: { kind: "list", values: ["1658438"] } }],
      unread: [{ start: 8, end: 17 }],
    });
    expect(modelRead("1214-02, 2 per case, SKU", false)).toMatchObject({
      items: [{ value: "1214-02" }],
      unread: [{ start: 20, end: 24 }],
    });
  });

  it("reads packaging notes on DI labels without inventing a model", () => {
    const spec = read(
      "Model Number: 8008000. UDI-DI (Case): 05030267166497. UDI-DI (Single Unit): 5030267150649. Lot Numbers: 1240555, 1240793.",
    );
    expect(spec.confidence).toBe("full");
    expect(spec.models).toEqual(["8008000"]);
    expect(spec.udiDIs.map(({ gtin }) => gtin)).toEqual([
      "05030267166497",
      "05030267150649",
    ]);
  });

  it("keeps grouped serials with the model that lists them", () => {
    const spec = read(
      "Model Number (Serial Numbers): KC-50090(580854, 582278), KC-50117(552924).",
    );
    expect(spec.confidence).toBe("full");
    const match = (model: string, serial: string) =>
      prepareMatch(spec, source).match({ ...device, model, serial })?.tier;
    expect(match("KC-50090", "582278")).toBe("exact");
    expect(match("KC-50117", "582278")).toBe("excluded");
  });

  it("requires a serial and its paired lot from the same entry", () => {
    const spec = read(
      "Model No X02. Serial Numbers: PA7D311G (Lot P-13), PA7D237G (Lot P-12)",
    );
    const match = (serial: string, lot: string) =>
      prepareMatch(spec, source).match({ ...device, model: "X02", serial, lot })
        ?.tier;
    expect(match("PA7D311G", "P-13")).toBe("exact");
    expect(match("PA7D311G", "P-12")).not.toBe("exact");
  });

  it("reads common label variants and leaves mixed ranges for review", () => {
    expect(
      read(
        "Catalog Number: 543; Primary-DI 04046963594947; Lot 37041185; Exp 19MAR2030;",
      ),
    ).toMatchObject({
      confidence: "full",
      lots: [{ kind: "list", values: ["37041185"] }],
    });
    expect(
      read("Model Number: 386594 Batch/Lot Number: 4L0054").confidence,
    ).toBe("full");
    const mixed = read(
      "Model Number: 160021 Affected SN range: 13636 till 13950 and 13966 till 14753 13797",
    );
    expect(mixed.serials).toEqual([
      { kind: "range", from: "13636", to: "13950" },
    ]);
    expect(mixed.confidence).toBe("partial");
  });
});
