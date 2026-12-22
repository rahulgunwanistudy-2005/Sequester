import graph, { types } from "@forge/teamwork-graph";
import { rows, stamp, unpack, write } from "../../db/sql";
import type { Recall } from "../../shared/domain";
import { DomainError } from "../../shared/errors";
import { readRecall, sourceURL } from "../fda/client";

type Document = Extract<types.Object, { "atlassian:document": unknown }>;

export function fdaDocument(recall: Recall, changedAt: string): Document {
  const text = [
    recall.product,
    "Reason for recall\n" + recall.reason,
    "Device identifiers\n" + recall.code + "\n" + recall.moreCode,
    "Distribution\n" + recall.distribution,
  ]
    .join("\n\n")
    .slice(0, 24_000);
  return {
    schemaVersion: "1.0",
    id: recall.number,
    updateSequenceNumber: Date.parse(changedAt),
    displayName: [
      recall.number,
      recall.classification,
      recall.firm,
      recall.product,
    ]
      .join(" · ")
      .slice(0, 220),
    description: recall.reason.slice(0, 500),
    url: sourceURL(recall.number),
    createdAt: (recall.initiatedDate || recall.reportDate) + "T00:00:00.000Z",
    lastUpdatedAt: changedAt,
    permissions: {
      accessControls: [{ principals: [{ type: "ATLASSIAN_WORKSPACE" }] }],
    },
    "atlassian:document": {
      type: { category: "DOCUMENT" },
      content: { mimeType: "text/plain", text },
      labels: ["FDA", "Device recall", recall.classification],
    },
  };
}

export async function connectionChanged(id: string, active: boolean) {
  await write(
    `INSERT INTO graph_sync (connection_id,active,error) VALUES (?,?,'')
     ON DUPLICATE KEY UPDATE active=VALUES(active),error=''`,
    id,
    active,
  );
}

export async function syncConnection(id: string) {
  const [sync] = await rows<{
    active: boolean;
    cursor_at: string;
    cursor_number: string;
  }>(
    "SELECT active,cursor_at,cursor_number FROM graph_sync WHERE connection_id=?",
    id,
  );
  if (!sync?.active) return false;
  const page = await rows<{
    number: string;
    raw_json: unknown;
    changed_at: string;
  }>(
    `SELECT number,raw_json,changed_at FROM recall
     WHERE changed_at>? OR (changed_at=? AND number>?) ORDER BY changed_at,number LIMIT 20`,
    sync.cursor_at,
    sync.cursor_at,
    sync.cursor_number,
  );
  const last = page.at(-1);
  if (!last) return false;
  const objects = page.map((row) =>
    fdaDocument(readRecall(unpack(row.raw_json)), row.changed_at),
  );
  const response = await graph.setObjects({
    connectionId: id,
    objects,
    operationType: types.OperationType.NORMAL,
  });
  if (!response.success || response.results?.rejected?.length) {
    await write(
      "UPDATE graph_sync SET error=? WHERE connection_id=?",
      "Teamwork Graph rejected a batch. The sync cursor was preserved.",
      id,
    );
    throw new DomainError("upstream", "Teamwork Graph rejected a batch.");
  }
  await write(
    `UPDATE graph_sync SET cursor_at=?,cursor_number=?,last_run_at=?,objects_sent=objects_sent+?,error=''
     WHERE connection_id=? AND active=TRUE`,
    last.changed_at,
    last.number,
    stamp(),
    page.length,
    id,
  );
  return page.length === 20;
}
