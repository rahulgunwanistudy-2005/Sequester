import { rows, saveSetting, setting, stamp, unpack, write } from "../../db/sql";
import type {
  Campaign,
  CampaignItem,
  CampaignState,
  Device,
  Remedy,
} from "../../shared/domain";
import { DomainError } from "../../shared/errors";
import { equipmentWriter, findDevice } from "../assets/inventory";
import { cachedRecall, reading } from "../fda/store";
import { parserVersion } from "../parser/parse";
import { prepareMatch } from "../matcher/match";
import { listMatches, matchProof, matchSummary } from "../matcher/repository";
import { campaignIssues, completeIssue } from "./jira";
import { closeGate, terminalStatus } from "./state";

export interface Setup {
  project: string;
  pollHours: number;
  departmentAssignees: Record<string, string>;
  portalRequestType?: number;
}
export const setup = async (): Promise<Setup> =>
  (await setting<Setup>("setup")) ?? {
    project: "",
    pollHours: 1,
    departmentAssignees: {},
  };

interface CampaignRow {
  id: string;
  state: CampaignState;
  jira_parent_key: string;
  project_key: string;
  opened_at: string;
  closed_at: string;
  prepared: boolean;
}
interface ItemRow {
  object_id: string;
  task_key: string;
  device: Device | string;
  located_at: string;
  sequestered_at: string;
  remedy: Remedy | "";
  note: string;
  verified_by: string;
  verified_at: string;
  proof: string;
}

const asItem = (row: ItemRow): CampaignItem => ({
  device: unpack(row.device),
  taskKey: row.task_key,
  locatedAt: row.located_at,
  sequesteredAt: row.sequestered_at,
  remedy: row.remedy,
  note: row.note,
  verifiedBy: row.verified_by,
  verifiedAt: row.verified_at,
});

export async function campaign(
  number: string,
  issue?: string,
): Promise<Campaign | null> {
  const [header] = await rows<CampaignRow>(
    "SELECT * FROM campaign WHERE id=?",
    number,
  );
  if (!header) return null;
  const { recall } = await cachedRecall(number);
  const department = issue && issue !== header.jira_parent_key ? issue : "";
  const items = await rows<ItemRow>(
    "SELECT * FROM campaign_item WHERE campaign_id=?" +
      (department ? " AND task_key=?" : "") +
      " ORDER BY department_id,object_id",
    number,
    ...(department ? [department] : []),
  );
  return {
    id: number,
    recallNumber: number,
    reportDate: recall.reportDate,
    projectKey: header.project_key,
    state: header.state,
    parentKey: header.jira_parent_key,
    openedAt: header.opened_at,
    closedAt: header.closed_at,
    items: items.map(asItem),
  };
}

export async function campaignForIssue(issue: string) {
  const [found] = await rows<{ id: string }>(
    "SELECT id FROM campaign WHERE jira_parent_key=? UNION SELECT campaign_id AS id FROM campaign_item WHERE task_key=? LIMIT 1",
    issue,
    issue,
  );
  return found ? campaign(found.id, issue) : null;
}

export async function prepareCampaign(
  number: string,
  actor: string,
  includeProbable: boolean,
) {
  const [existing] = await rows<CampaignRow>(
    "SELECT * FROM campaign WHERE id=?",
    number,
  );
  if (existing?.prepared) return;
  const config = await setup();
  if (!config.project)
    throw new DomainError(
      "missing",
      "Choose a JSM project in Sequester setup.",
    );
  const summary = await matchSummary(number);
  if (!summary.current || !summary.inventory)
    throw new DomainError(
      "conflict",
      "Run a current equipment match before opening a campaign.",
    );
  const [targets] = await listMatches(number, { action: true, limit: 1 });
  if (!targets || (!includeProbable && !summary.counts.exact))
    throw new DomainError(
      "conflict",
      "Confirm at least one eligible match before opening the campaign.",
    );
  await write(
    "INSERT IGNORE INTO campaign (id,state,project_key,actor,opened_at) VALUES (?,'opening',?,?,?)",
    number,
    config.project,
    actor,
    stamp(),
  );
  await write(
    `INSERT IGNORE INTO campaign_item (campaign_id,object_id,department_id,device,proof,note)
     SELECT r.number,m.object_id,JSON_UNQUOTE(JSON_EXTRACT(m.data,'$.device.departmentId')),JSON_EXTRACT(m.data,'$.device'),m.proof,''
     FROM match_run r JOIN recall f ON f.number=r.number AND f.revision=r.revision
     JOIN match_result m ON m.run_id=r.run_id AND m.number=r.number
     LEFT JOIN decision d ON d.number=m.number AND d.object_id=m.object_id AND d.proof=m.proof
     WHERE r.number=? AND r.parser_version=? AND ((m.tier='exact' AND COALESCE(d.decision,'pending')<>'dismissed')
     ${includeProbable ? "OR (m.tier='probable' AND d.decision='confirmed')" : ""})`,
    number,
    parserVersion,
  );
  const [item] = await rows<{ object_id: string }>(
    "SELECT object_id FROM campaign_item WHERE campaign_id=? LIMIT 1",
    number,
  );
  if (!item)
    throw new DomainError(
      "conflict",
      "The selected matches are no longer current.",
    );
  await write("UPDATE campaign SET prepared=TRUE WHERE id=?", number);
}

export async function applyCampaign(number: string, actor: string) {
  const current = await campaign(number);
  if (!current || current.state !== "opening") return;
  const data = await reading(number);
  const writer = await equipmentWriter();
  const matcher = prepareMatch(data.spec, data.recall);
  const [pending] = await rows<{ total: number }>(
    "SELECT COUNT(*) AS total FROM campaign_item WHERE campaign_id=? AND sequestered_at=''",
    number,
  );
  const batch = await rows<ItemRow>(
    "SELECT * FROM campaign_item WHERE campaign_id=? AND sequestered_at='' ORDER BY object_id LIMIT 50",
    number,
  );
  for (const item of batch) {
    const live = await writer.read(item.object_id);
    const match = matcher.match(live);
    if (
      !match ||
      matchProof(match, data.revision) !== item.proof ||
      live.status === "Retired"
    ) {
      throw new DomainError(
        "conflict",
        "Evidence changed for " +
          live.assetTag +
          ". Refresh inventory and review this campaign.",
      );
    }
    const at = await writer.change(live, number, actor, "apply");
    await write(
      "UPDATE campaign_item SET sequestered_at=? WHERE campaign_id=? AND object_id=?",
      at,
      number,
      item.object_id,
    );
  }
  if (Number(pending?.total ?? 0) > batch.length) return "more";

  const issues = await campaignIssues(current.projectKey, data.recall, actor);
  const parent = current.parentKey || (await issues.parent());
  await write(
    "UPDATE campaign SET jira_parent_key=? WHERE id=?",
    parent,
    number,
  );
  const { departmentAssignees } = await setup();
  const departments = new Map<string, Device[]>();
  for (const { device, taskKey } of current.items) {
    if (taskKey) continue;
    const group = departments.get(device.departmentId) ?? [];
    group.push({
      ...device,
      assignee: departmentAssignees[device.departmentId] ?? device.assignee,
    });
    departments.set(device.departmentId, group);
  }
  for (const [id, devices] of departments) {
    const task = await issues.department(
      parent,
      id,
      devices[0]!.department,
      devices,
    );
    await write(
      "UPDATE campaign_item SET task_key=? WHERE campaign_id=? AND department_id=?",
      task,
      number,
      id,
    );
  }
  await write(
    "UPDATE campaign SET state='open' WHERE id=? AND state='opening'",
    number,
  );
}

export type ItemUpdate =
  | { step: "locate" }
  | { step: "remedy"; remedy: Remedy; note: string }
  | { step: "verify" };

export async function updateCampaignItem(
  number: string,
  id: string,
  update: ItemUpdate,
  actor: string,
  issue?: string,
) {
  const [item] = await rows<
    ItemRow & { state: CampaignState; jira_parent_key: string }
  >(
    "SELECT i.*,c.state,c.jira_parent_key FROM campaign_item i JOIN campaign c ON c.id=i.campaign_id WHERE c.id=? AND i.object_id=?",
    number,
    id,
  );
  if (
    !item ||
    (issue && issue !== item.task_key && issue !== item.jira_parent_key)
  )
    throw new DomainError("missing", "That device is outside this work item.");
  if (item.state !== "open")
    throw new DomainError("conflict", "This campaign is not open for edits.");
  const now = stamp();
  const guard =
    " WHERE campaign_id=? AND object_id=? AND EXISTS (SELECT 1 FROM campaign WHERE id=? AND state='open')";
  if (update.step === "locate") {
    await write(
      "UPDATE campaign_item SET located_at=?,verified_at='',verified_by='',note=IF(remedy='not-found-escalated','',note),remedy=IF(remedy='not-found-escalated','',remedy)" +
        guard +
        " AND (located_at='' OR remedy='not-found-escalated')",
      now,
      number,
      id,
      number,
    );
  } else if (update.step === "remedy") {
    const escalated = update.remedy === "not-found-escalated";
    if (escalated && !update.note.trim())
      throw new DomainError(
        "input",
        "Enter who received the escalation and how to follow up.",
      );
    if (
      !escalated &&
      (!item.located_at || item.remedy === "not-found-escalated")
    ) {
      throw new DomainError(
        "conflict",
        "Locate the device before recording a physical remedy.",
      );
    }
    await write(
      "UPDATE campaign_item SET located_at=IF(located_at='',?,located_at),remedy=?,note=?,verified_at='',verified_by=''" +
        guard,
      now,
      update.remedy,
      update.note,
      number,
      id,
      number,
    );
  } else {
    if (!item.located_at || !item.sequestered_at || !item.remedy)
      throw new DomainError(
        "conflict",
        "Locate the device and record a remedy before verification.",
      );
    const changed = await write(
      "UPDATE campaign_item SET verified_at=?,verified_by=?" +
        guard +
        " AND remedy=? AND note=?",
      now,
      actor,
      number,
      id,
      number,
      item.remedy,
      item.note,
    );
    if (!changed.affectedRows)
      throw new DomainError(
        "conflict",
        "The checklist changed. Review it before verifying again.",
      );
  }
}

export async function finishCampaign(number: string, actor: string) {
  const current = await campaign(number);
  if (!current || current.state === "closed") return;
  if (current.state === "open") {
    if (!closeGate(current).allowed)
      throw new DomainError(
        "conflict",
        "Every device needs a located or escalated record, remedy and verification.",
      );
    await write(
      `UPDATE campaign SET state='closing' WHERE id=? AND state='open' AND NOT EXISTS (
      SELECT 1 FROM campaign_item WHERE campaign_id=? AND (located_at='' OR sequestered_at='' OR remedy='' OR verified_by='' OR verified_at='')
    )`,
      number,
      number,
    );
    const [checked] = await rows<{ state: CampaignState }>(
      "SELECT state FROM campaign WHERE id=?",
      number,
    );
    if (checked?.state !== "closing")
      throw new DomainError(
        "conflict",
        "The close gate changed. Review the checklist again.",
      );
  } else if (current.state !== "closing")
    throw new DomainError(
      "conflict",
      "Wait until this campaign opens before closing it.",
    );

  const cursor = await setting<string>("close:" + number);
  const batch = await rows<ItemRow>(
    "SELECT * FROM campaign_item WHERE campaign_id=? AND object_id>? ORDER BY object_id LIMIT 51",
    number,
    cursor ?? "",
  );
  const writer = await equipmentWriter();
  for (const item of batch.slice(0, 50)) {
    const device = await writer.read(item.object_id);
    await writer.change(
      device,
      number,
      actor,
      "close",
      terminalStatus(asItem(item)),
    );
    await saveSetting("close:" + number, item.object_id);
  }
  if (batch.length > 50) return "more";
  const tasks = new Set(
    current.items.map((item) => item.taskKey).filter(Boolean),
  );
  for (const key of tasks) await completeIssue(key, actor);
  if (current.parentKey) await completeIssue(current.parentKey, actor);
  await write(
    "UPDATE campaign SET state='closed',closed_at=? WHERE id=? AND state='closing'",
    stamp(),
    number,
  );
}

export async function deviceStatus(identifier: string) {
  const device = await findDevice(identifier);
  if (!device) return { state: "unknown" as const, recalls: [] };
  const recorded = await rows<{ number: string; classification: string }>(
    `SELECT r.number,r.classification FROM recall r JOIN campaign c ON c.id=r.number AND c.state IN ('opening','open','closing')
     JOIN campaign_item i ON i.campaign_id=c.id WHERE i.object_id=? AND i.sequestered_at<>''`,
    device.id,
  );
  const notices = new Map(recorded.map((row) => [row.number, row]));
  for (const number of device.activeRecalls) {
    if (notices.has(number)) continue;
    const [row] = await rows<{ number: string; classification: string }>(
      "SELECT number,classification FROM recall WHERE number=?",
      number,
    );
    notices.set(number, row ?? { number, classification: "" });
  }
  if (
    notices.size ||
    device.status === "Sequestered" ||
    device.status === "Retired"
  )
    return { state: "hold" as const, recalls: [...notices.values()] };
  const potential = await rows<{ number: string; classification: string }>(
    `SELECT r.number,r.classification FROM match_result m JOIN match_run u ON u.number=m.number AND u.run_id=m.run_id
     JOIN recall r ON r.number=u.number AND r.revision=u.revision
     LEFT JOIN campaign c ON c.id=r.number AND c.state='closed'
     LEFT JOIN campaign_item i ON i.campaign_id=c.id AND i.object_id=m.object_id
     LEFT JOIN decision d ON d.number=m.number AND d.object_id=m.object_id AND d.proof=m.proof
     WHERE m.object_id=? AND u.parser_version=? AND m.tier IN ('exact','probable') AND i.object_id IS NULL AND COALESCE(d.decision,'pending')<>'dismissed'
     ORDER BY r.report_date DESC LIMIT 12`,
    device.id,
    parserVersion,
  );
  return {
    state: potential.length ? ("review" as const) : ("clear" as const),
    recalls: potential,
  };
}
