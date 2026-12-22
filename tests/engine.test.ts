import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { Device } from "../src/shared/domain";
import {
  checkDigit,
  packagingReference,
  readDI,
} from "../src/services/gs1/gtin";
import {
  familyKey,
  manufacturerKey,
  prepareMatch,
} from "../src/services/matcher/match";
import { readDateRange } from "../src/services/parser/dates";
import {
  modelKey,
  rangeContains,
  readIdentifierRule,
} from "../src/services/parser/identifiers";
import { parseRecall } from "../src/services/parser/parse";
import {
  campaignCSV,
  closeGate,
  effectiveness,
  terminalStatus,
} from "../src/services/campaign/state";
import type { Campaign, CampaignItem } from "../src/shared/domain";

const read = (code: string, product = "", moreCode = "") =>
  parseRecall({ code, product, moreCode });
const pump = {
  firm: "Example Medical, LLC",
  product: "Volumetric infusion pump",
  productCode: "",
};
const device: Device = {
  id: "1",
  assetTag: "IV-0142",
  serial: "0078",
  lot: "0624004HF",
  mfgDate: "2019-06-20",
  model: "PSN8695P",
  di: "00889950001929",
  packagingDIs: [],
  manufacturer: "Example Medical",
  manufacturerAliases: [],
  family: "infusion-pump",
  departmentId: "1",
  department: "ICU",
  assignee: "",
  location: "Bay 2",
  status: "In service",
  activeRecalls: [],
  updatedAt: "",
};

describe("GS1", () => {
  it("normalizes a valid FDA GTIN, rejects invalid inputs and avoids variable-measure equivalence", () => {
    expect(readDI("(01) 00885 914010549")).toEqual({
      value: {
        gtin: "00885914010549",
        indicator: "0",
        itemReference: "088591401054",
      },
    });
    expect(readDI("10889950001926")).toMatchObject({
      value: { indicator: "1" },
    });
    expect(readDI("10889950001927")).toMatchObject({
      reason: "Invalid GS1 check digit",
    });
    expect(readDI("ABC123")).toMatchObject({
      reason: "Unsupported GTIN length or format",
    });
    expect(
      packagingReference({
        gtin: "90000000000003",
        indicator: "9",
        itemReference: "000000000000",
      }),
    ).toBe("");
  });

  it("accepts computed check digits and rejects single digit changes", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 9 }), {
          minLength: 13,
          maxLength: 13,
        }),
        (digits) => {
          const body = digits.join("");
          const digit = checkDigit(body);
          expect(readDI(body + digit)).toHaveProperty("value");
          expect(readDI(body + ((Number(digit) + 1) % 10))).toHaveProperty(
            "reason",
          );
        },
      ),
    );
  });
});

describe("identifier rules", () => {
  it("recognizes lists, intervals, all, prefix and suffix without normalizing away zeros", () => {
    expect(readIdentifierRule(" AB012 ")).toEqual({
      kind: "list",
      values: ["AB012"],
    });
    expect(readIdentifierRule("A001 through A005")).toEqual({
      kind: "range",
      from: "A001",
      to: "A005",
    });
    expect(readIdentifierRule("180-199")).toEqual({
      kind: "range",
      from: "180",
      to: "199",
    });
    expect(readIdentifierRule("A005 to B001")).toBeUndefined();
    expect(readIdentifierRule("A005–A001")).toBeUndefined();
    expect(readIdentifierRule("AB-12-CD")).toEqual({
      kind: "list",
      values: ["AB-12-CD"],
    });
    expect(readIdentifierRule("All lots")).toEqual({ kind: "all" });
    expect(readIdentifierRule("starting with AB")).toEqual({
      kind: "prefix",
      value: "AB",
    });
    expect(readIdentifierRule("ending in 03")).toEqual({
      kind: "suffix",
      value: "03",
    });
    expect(modelKey(" psn-8695p ")).toBe("PSN8695P");
    expect(rangeContains("L009A", "L103A", "L016A")).toBe(true);
    expect(rangeContains("L009A", "L103A", "L16A")).toBe(false);
    expect(rangeContains("L009A", "L103A", "L016B")).toBe(false);
    expect(rangeContains("AB", "XYZ", "DEF")).toBe(false);
  });

  it("holds at both inclusive bounds and rejects out-of-range candidates", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 0, max: 99_000 }),
        (lower, width) => {
          const code = (value: number) =>
            "L" + String(value).padStart(8, "0") + "A";
          const upper = lower + width;
          expect(rangeContains(code(lower), code(upper), code(lower))).toBe(
            true,
          );
          expect(rangeContains(code(lower), code(upper), code(upper))).toBe(
            true,
          );
          expect(rangeContains(code(lower), code(upper), code(upper + 1))).toBe(
            false,
          );
          expect(rangeContains(code(lower), code(upper), code(lower - 1))).toBe(
            false,
          );
        },
      ),
    );
  });
});

describe("FDA reading", () => {
  it("extracts validated case DI, model and exact lots with source offsets", () => {
    const code =
      "Model/Catalog Number: PSN8695P (HSI Item No. 600-9795); UDI-DI: 10889950001926; Lot Numbers: 0624001HF, 0624004HF, 0624010HF;";
    const spec = read(code);
    expect(spec).toMatchObject({
      confidence: "full",
      models: ["PSN8695P"],
      lots: [{ kind: "list", values: ["0624001HF", "0624004HF", "0624010HF"] }],
    });
    expect(
      spec.spans
        .filter(({ role }) => role === "lot")
        .map(({ start, end }) => code.slice(start, end)),
    ).toEqual(["0624001HF", "0624004HF", "0624010HF"]);
  });

  it("recognizes manufacture and expiry intervals and does not broaden all lots with a date", () => {
    const spec = read(
      "Lot Code: Model Number: 553323 UDI-DI: (01) 00885914010549 All Lots produced from 01SEP2016 to 01MAR2023",
    );
    expect(spec).toMatchObject({
      confidence: "full",
      mfgDateRange: { from: "2016-09-01", to: "2023-03-01" },
      allUnits: false,
    });
    expect(
      read("Model: 01; Expiration Date: 2027-01-01 through 12/31/2027")
        .expiryDateRange,
    ).toEqual({ from: "2027-01-01", to: "2027-12-31" });
    expect(
      readDateRange("between September 2016 and February 2020")?.value,
    ).toEqual({ from: "2016-09-01", to: "2020-02-29" });
    expect(readDateRange("February 31, 2020 to March 1, 2020")).toBeUndefined();
    expect(readDateRange("2025-01-02 through 2025-01-01")).toBeUndefined();
    expect(read("Model Number 553323; All units distributed").allUnits).toBe(
      true,
    );
  });

  it("preserves grouped rules and marks qualifiers and invalid GTIN for review", () => {
    expect(
      read("Model: P123; Lot: 1300 except 1301").unparsed,
    ).not.toHaveLength(0);
    expect(
      read("Model: P123; Lot: 1300; Model: P124; Lot: 1301").scopes,
    ).toMatchObject([
      { models: ["P123"], lots: [{ kind: "list", values: ["1300"] }] },
      { models: ["P124"], lots: [{ kind: "list", values: ["1301"] }] },
    ]);
    expect(
      read("UDI-DI: 10889950001927; Serial Numbers: 78 79 80").confidence,
    ).toBe("partial");
    expect(read("See attached spreadsheet").confidence).toBe("unparsed");
    expect(read("Lot: 981", "Radial catheter REF: MOD09").confidence).toBe(
      "full",
    );
    expect(
      read("(01)00815520300021(10)AB09(21)SN124", "Model No. P123").serials,
    ).toContainEqual({ kind: "list", values: ["SN124"] });
    expect(
      read(
        "Date of production unavailable",
        "",
        "Serial Numbers: 009 through 010",
      ).serials,
    ).toContainEqual({ kind: "range", from: "009", to: "010" });
  });
});

describe("equipment matching", () => {
  it("distinguishes exact, missing, excluded, manufacturer-only, and unrelated", () => {
    const match = prepareMatch(
      read("Model: PSN8695P; Lot Number: 0624004HF"),
      pump,
    ).match;
    expect(match(device)?.tier).toBe("exact");
    expect(match({ ...device, lot: "" })?.tier).toBe("probable");
    expect(match({ ...device, lot: "0624005HF" })?.tier).toBe("excluded");
    expect(
      match({
        ...device,
        model: "OTHER",
        manufacturer: "EM",
        manufacturerAliases: ["EXAMPLE Medical Inc."],
      })?.tier,
    ).toBe("possible");
    expect(
      match({ ...device, model: "OTHER", manufacturer: "Different" }),
    ).toBeUndefined();
    expect(
      match({ ...device, model: "OTHER", family: "suture" }),
    ).toBeUndefined();
    expect(manufacturerKey("Éxample Medical Inc.")).toBe("example medical");
    expect(familyKey("Defibrillator system")).toBe("defibrillator");
    expect(familyKey("Dietary container")).toBe("");
  });

  it("requires a recorded packaging-level DI before using it as exact", () => {
    const match = prepareMatch(
      read("Model: PSN8695P; UDI-DI: 10889950001926; Lot: 0624004HF"),
      pump,
    ).match;
    const each = "0088995000192" + checkDigit("0088995000192");
    expect(match({ ...device, di: each })?.tier).toBe("probable");
    expect(
      match({ ...device, di: each, packagingDIs: ["10889950001926"] })?.tier,
    ).toBe("exact");
    expect(match({ ...device, di: "10889950001926" })?.tier).toBe("exact");
  });

  it("handles date, interval, all, and review-only effects", () => {
    expect(
      prepareMatch(
        read("Model: PSN8695P; Manufactured from 01SEP2016 to 01MAR2023"),
        pump,
      ).match(device)?.tier,
    ).toBe("exact");
    expect(
      prepareMatch(read("Model: PSN8695P; Serial: 0070 to 0090"), pump).match(
        device,
      )?.tier,
    ).toBe("exact");
    expect(
      prepareMatch(read("Model: PSN8695P; Serial: ending in 78"), pump).match(
        device,
      )?.tier,
    ).toBe("exact");
    expect(
      prepareMatch(
        read("Model: PSN8695P; Serial: starting with 00"),
        pump,
      ).match(device)?.tier,
    ).toBe("exact");
    expect(
      prepareMatch(read("Model: PSN8695P; Lot Number: All"), pump).match(device)
        ?.tier,
    ).toBe("exact");
    expect(
      prepareMatch(
        read("Model: PSN8695P; Lot: 0624004HF; see separate file"),
        pump,
      ).match(device)?.tier,
    ).toBe("probable");
    expect(
      prepareMatch(
        read("Model: PSN8695P; Expiry Date: 2027-01-01 to 2027-12-31"),
        pump,
      ).match(device)?.tier,
    ).toBe("probable");
    expect(
      prepareMatch(read("Model: PSN8695P"), pump).match(device)?.tier,
    ).toBe("probable");
  });
});

const hold = "2026-12-21T00:30:00.000Z";
const verified: CampaignItem = {
  device,
  taskKey: "E-1",
  locatedAt: hold,
  sequesteredAt: hold,
  remedy: "repaired",
  note: '=updated "label"',
  verifiedBy: "staff",
  verifiedAt: hold,
};
const campaign: Campaign = {
  id: "Z-0123-2027",
  recallNumber: "Z-0123-2027",
  reportDate: "2026-12-21",
  state: "open",
  projectKey: "E",
  parentKey: "E-0",
  closedAt: "",
  openedAt: hold,
  items: [verified],
};

describe("campaign close gate", () => {
  it("checks every device and requires open state", () => {
    expect(closeGate(campaign).allowed).toBe(true);
    expect(closeGate({ ...campaign, state: "closing" }).allowed).toBe(false);
    expect(closeGate({ ...campaign, items: [] }).allowed).toBe(false);
    const blocked = {
      ...verified,
      sequesteredAt: "",
      locatedAt: "",
      remedy: "not-found-escalated" as const,
      note: "",
      verifiedAt: "",
    };
    expect(
      closeGate({ ...campaign, items: [verified, blocked] }).pending[0]
        ?.missing,
    ).toEqual([
      "Locate or escalate",
      "Apply Assets hold",
      "Verify remedy",
      "Record escalation details",
    ]);
    expect(
      closeGate({ ...campaign, items: [{ ...verified, remedy: "" }] }).allowed,
    ).toBe(false);
  });

  it("counts verified disposition and leaves an escalated item on hold", () => {
    expect(terminalStatus(verified)).toBe("Remediated");
    expect(terminalStatus({ ...verified, remedy: "returned-to-vendor" })).toBe(
      "Retired",
    );
    expect(
      terminalStatus({ ...verified, remedy: "not-found-escalated" }),
    ).toBeUndefined();
    expect(effectiveness(campaign)).toMatchObject({
      located: 1,
      sequestered: 1,
      remediated: 1,
      verified: 1,
      minutes: 30,
    });
    expect(
      effectiveness({
        ...campaign,
        items: [{ ...verified, remedy: "not-found-escalated" }],
      }),
    ).toMatchObject({ located: 0, escalated: 1 });
    expect(effectiveness({ ...campaign, items: [] }).minutes).toBeNull();
    expect(campaignCSV(campaign)).toContain('"\'=updated ""label"""');
  });
});
