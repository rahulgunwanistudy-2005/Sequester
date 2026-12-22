import type { Campaign, CampaignItem, DeviceStatus } from "../../shared/domain";

export function missingSteps(item: CampaignItem) {
  return [
    item.locatedAt ? "" : "Locate or escalate",
    item.sequesteredAt ? "" : "Apply Assets hold",
    item.remedy ? "" : "Record remedy",
    item.verifiedBy && item.verifiedAt ? "" : "Verify remedy",
    item.remedy === "not-found-escalated" && !item.note.trim()
      ? "Record escalation details"
      : "",
  ].filter(Boolean);
}

export function closeGate(campaign: Campaign) {
  const pending = campaign.items.flatMap((item) => {
    const missing = missingSteps(item);
    return missing.length ? [{ assetTag: item.device.assetTag, missing }] : [];
  });
  return {
    allowed:
      campaign.state === "open" && campaign.items.length > 0 && !pending.length,
    pending,
  };
}

export function terminalStatus(item: CampaignItem): DeviceStatus | undefined {
  if (item.remedy === "removed" || item.remedy === "returned-to-vendor")
    return "Retired";
  if (item.remedy === "repaired" || item.remedy === "software-updated")
    return "Remediated";
  return undefined;
}

export function effectiveness(campaign: Campaign) {
  let first = "";
  const result = {
    located: 0,
    sequestered: 0,
    remediated: 0,
    escalated: 0,
    verified: 0,
    minutes: null as number | null,
  };
  for (const item of campaign.items) {
    if (item.locatedAt && item.remedy !== "not-found-escalated")
      result.located++;
    if (item.sequesteredAt) {
      result.sequestered++;
      if (!first || item.sequesteredAt < first) first = item.sequesteredAt;
    }
    if (terminalStatus(item)) result.remediated++;
    if (item.remedy === "not-found-escalated") result.escalated++;
    if (item.verifiedAt) result.verified++;
  }
  if (first)
    result.minutes = Math.max(
      0,
      Math.round((Date.parse(first) - Date.parse(campaign.reportDate)) / 60000),
    );
  return result;
}

function cell(value: string) {
  const escaped = /^[\s]*[=+\-@\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + escaped.replace(/"/g, '""') + '"';
}

export function campaignCSV(campaign: Campaign) {
  return [
    [
      "Recall",
      "Asset tag",
      "Serial",
      "Department",
      "Located or escalated at",
      "Sequestered at",
      "Remedy",
      "Notes",
      "Verified by",
      "Verified at",
      "Jira task",
    ],
    ...campaign.items.map((item) => [
      campaign.recallNumber,
      item.device.assetTag,
      item.device.serial,
      item.device.department,
      item.locatedAt,
      item.sequesteredAt,
      item.remedy,
      item.note,
      item.verifiedBy,
      item.verifiedAt,
      item.taskKey,
    ]),
  ]
    .map((row) => row.map(cell).join(","))
    .join("\r\n");
}
