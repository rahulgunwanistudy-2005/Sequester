import type {
  Campaign,
  CampaignItem,
  Device,
  Match,
  Tier,
} from "../../src/shared/domain";
import type { Setup } from "../../src/services/campaign/service";
import {
  campaignCSV,
  closeGate,
  terminalStatus,
} from "../../src/services/campaign/state";
import { readRecall } from "../../src/services/fda/client";
import { familyKey, prepareMatch } from "../../src/services/matcher/match";
import { parseRecall } from "../../src/services/parser/parse";
import raw from "./preview-data.json";

const recalls = raw.map(readRecall);
const specimens = recalls.map((recall) => ({
  recall,
  spec: parseRecall(recall),
}));
const now = new Date().toISOString();
const locationNames = [
  "ICU",
  "Biomed workshop",
  "Operating room",
  "Cardiology",
  "Emergency",
];
const config: Setup = {
  project: "BIOMED",
  pollHours: 1,
  portalRequestType: 12,
  departmentAssignees: {},
};
const notify = () => window.dispatchEvent(new Event("sequester-preview"));
const key = "sequester-dev-preview-v1";
type Session = {
  campaigns: Record<string, Campaign>;
  decisions: Record<string, Match["decision"]>;
};
const session: Session = JSON.parse(
  sessionStorage.getItem(key) ?? '{"campaigns":{},"decisions":{}}',
);
function save() {
  sessionStorage.setItem(key, JSON.stringify(session));
  notify();
}
function makeDevice(
  entry: (typeof specimens)[number],
  index: number,
  position: number,
): Device {
  const { recall, spec } = entry;
  const rule = spec.lots[0] ?? spec.serials[0];
  const code =
    rule?.kind === "list"
      ? (rule.values[0] ?? "")
      : rule?.kind === "range"
        ? rule.from
        : "";
  const assetTag =
    (index === 0 ? "IV" : "EQ") +
    "-" +
    String(index * 9 + position + 142).padStart(4, "0");
  return {
    id: String((index + 1) * 10 + position).padStart(4, "0"),
    assetTag,
    model: position === 5 ? "ALTERNATE-001" : (spec.models[0] ?? ""),
    di: position === 5 ? "" : (spec.udiDIs[0]?.gtin ?? ""),
    packagingDIs: [],
    lot:
      position === 3
        ? ""
        : position === 4
          ? "750000-OUT"
          : spec.lots.length
            ? code
            : "",
    serial:
      position === 3
        ? ""
        : position === 4
          ? "870001-OUT"
          : spec.serials.length
            ? code
            : "BIOMED-" + assetTag,
    mfgDate: "",
    manufacturer: recall.firm,
    manufacturerAliases: [],
    family: recall.productCode || familyKey(recall.product) || "",
    departmentId: String((position % 5) + 1),
    department: locationNames[position % 5]!,
    assignee: "",
    location: "Equipment bay " + (position + 1),
    status: "In service",
    activeRecalls: [],
    updatedAt: now,
  };
}
const devices = specimens
  .slice(0, 4)
  .flatMap((entry, index) =>
    Array.from({ length: 6 }, (_, position) =>
      makeDevice(entry, index, position),
    ),
  );
const unrelated: Device[] = Array.from({ length: 298 }, (_, position) => ({
  ...devices[0]!,
  id: String(1000 + position),
  assetTag: "EQ-" + String(1000 + position),
  model: "Training stock",
  di: "",
  manufacturer: "Demo Hospital Training Inventory",
  lot: "STOCK-26",
  serial: "TRAINING-" + position,
  department: locationNames[position % 5]!,
  activeRecalls: [],
}));
const inventory = [...devices, ...unrelated];
const pointer = { generation: "preview", at: now, count: inventory.length };

function matches(number: string) {
  const specimen = specimens.find(({ recall }) => recall.number === number);
  if (!specimen) return [];
  const matcher = prepareMatch(specimen.spec, specimen.recall);
  return inventory.flatMap((device) => {
    const match = matcher.match(device);
    return match
      ? [
          {
            ...match,
            decision: session.decisions[number + "/" + device.id] ?? "pending",
          } as Match,
        ]
      : [];
  });
}

function previewCampaign(number: string) {
  return session.campaigns[number];
}

export function preview(name: string, input: Record<string, unknown>) {
  const number = String(input.number ?? "")
    .trim()
    .toUpperCase();
  const specimen = specimens.find(({ recall }) => recall.number === number);
  const matchesFound = matches(number);
  const campaign = previewCampaign(number);
  switch (name) {
    case "feed": {
      const records = specimens
        .map(({ recall, spec }) => {
          const group = matches(recall.number);
          const tier = (tier: Tier) =>
            group.filter((row) => row.tier === tier).length;
          return {
            ...recall,
            product: recall.product.slice(0, 210),
            coverage: spec.confidence,
            matched: true,
            exact: tier("exact"),
            probable: tier("probable"),
            possible: tier("possible"),
          };
        })
        .filter(
          (row) =>
            (!input.classification ||
              input.classification === row.classification) &&
            (!input.coverage || input.coverage === row.coverage) &&
            (!input.status || input.status === row.status) &&
            (input.exposure === undefined ||
              input.exposure === row.exact + row.probable + row.possible > 0),
        );
      return { records, next: "", inventory: pointer, poll: { at: now } };
    }
    case "lookup":
      if (!specimen)
        throw new Error(
          "This recall is outside the local FDA capture. The Forge app queries openFDA for any Z-number.",
        );
      return { number };
    case "recall": {
      if (!specimen)
        throw new Error("Recall not found in the local FDA capture.");
      const counts: Partial<Record<Tier, number>> = {};
      for (const match of matchesFound)
        counts[match.tier] = (counts[match.tier] ?? 0) + 1;
      return {
        ...specimen,
        campaign,
        summary: { counts, current: true, at: now, inventory: pointer.count },
      };
    }
    case "matches":
      return { records: matchesFound, next: "" };
    case "decide":
      session.decisions[number + "/" + input.id] =
        input.decision as Match["decision"];
      save();
      return true;
    case "open": {
      if (!specimen) throw new Error("Recall unavailable.");
      if (!campaign) {
        const items = matchesFound.filter(
          ({ tier, decision }) =>
            tier === "exact" ||
            (tier === "probable" &&
              decision === "confirmed" &&
              input.includeProbable),
        );
        if (!items.length) throw new Error("Confirm an eligible match first.");
        session.campaigns[number] = {
          id: number,
          recallNumber: number,
          reportDate: specimen.recall.reportDate,
          openedAt: now,
          closedAt: "",
          parentKey: "BIOMED-24",
          projectKey: "BIOMED",
          state: "open",
          items: items.map(({ device }): CampaignItem => ({
            device: { ...device, status: "Sequestered" },
            taskKey: "BIOMED-" + (30 + Number(device.departmentId)),
            locatedAt: "",
            sequesteredAt: now,
            remedy: "",
            note: "",
            verifiedBy: "",
            verifiedAt: "",
          })),
        };
      }
      save();
      return true;
    }
    case "item": {
      const item = campaign?.items.find(({ device }) => device.id === input.id);
      if (!item) throw new Error("Device is outside the campaign.");
      const update = input.update as {
        step: string;
        remedy: CampaignItem["remedy"];
        note: string;
      };
      if (update.step === "locate") item.locatedAt = new Date().toISOString();
      else if (update.step === "remedy") {
        if (update.remedy === "not-found-escalated" && !update.note.trim())
          throw new Error("Record the escalation details.");
        if (update.remedy !== "not-found-escalated" && !item.locatedAt)
          throw new Error("Mark the device located first.");
        if (update.remedy === "not-found-escalated") item.locatedAt ||= now;
        item.remedy = update.remedy;
        item.note = update.note;
        item.verifiedBy = "";
        item.verifiedAt = "";
      } else if (item.remedy) {
        item.verifiedBy = "Preview reviewer";
        item.verifiedAt = now;
      }
      save();
      return true;
    }
    case "close":
      if (!campaign || !closeGate(campaign).allowed)
        throw new Error("Complete the checklist first.");
      campaign.state = "closed";
      campaign.closedAt = new Date().toISOString();
      save();
      return true;
    case "csv":
      if (!campaign) throw new Error("No campaign exists.");
      return campaignCSV(campaign);
    case "inventory": {
      const page = inventory
        .filter((device) => device.id > String(input.after ?? ""))
        .slice(0, 60);
      return {
        pointer,
        devices: page.map((device) => {
          const open = Object.values(session.campaigns).find((entry) =>
            entry.items.some((item) => item.device.id === device.id),
          );
          const item = open?.items.find(
            (entry) => entry.device.id === device.id,
          );
          return item
            ? {
                ...device,
                status:
                  open?.state === "closed"
                    ? (terminalStatus(item) ?? "Sequestered")
                    : "Sequestered",
              }
            : device;
        }),
        next: page.length === 60 ? page.at(-1)!.id : "",
        job: { phase: "done", at: now },
      };
    }
    case "portalConfig":
      return { enabled: true };
    case "deviceStatus": {
      const device = inventory.find(
        (row) => row.assetTag === String(input.assetTag).toUpperCase(),
      );
      if (!device) return { state: "unknown", recalls: [] };
      const open = Object.values(session.campaigns).filter(
        (campaign) =>
          campaign.state !== "closed" &&
          campaign.items.some((item) => item.device.id === device.id),
      );
      if (open.length)
        return {
          state: "hold",
          recalls: open.map((campaign) => ({
            number: campaign.recallNumber,
            classification:
              recalls.find((row) => row.number === campaign.recallNumber)
                ?.classification ?? "",
          })),
        };
      return { state: "clear", recalls: [] };
    }
    case "issueCampaign":
      return Object.values(session.campaigns)[0] ?? null;
    case "admin":
      return {
        config,
        assets: { workspaceId: "preview", schemaId: "15" },
        assetsAccess: true,
        inventory: pointer,
        poll: { at: now },
        jobs: {},
        graph: [],
        audit: [],
        hasKey: false,
      };
    case "settings":
      Object.assign(config, input);
      delete (config as Setup & { apiKey?: string }).apiKey;
      notify();
      return true;
    case "createSchema":
      return { done: true };
    case "adminJob":
      if (input.type === "reset") {
        session.campaigns = {};
        session.decisions = {};
        save();
      } else notify();
      return true;
    case "sync":
      notify();
      return true;
    default:
      throw new Error("This operation is available in Forge.");
  }
}
