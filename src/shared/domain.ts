export type Classification = "Class I" | "Class II" | "Class III";
export type Coverage = "full" | "partial" | "unparsed";

export interface Recall {
  number: string;
  eventId: string;
  classification: Classification;
  status: string;
  firm: string;
  product: string;
  code: string;
  moreCode: string;
  reason: string;
  reportDate: string;
  initiatedDate: string;
  distribution: string;
  productCode: string;
}

export type IdentifierRule =
  | { kind: "list"; values: string[] }
  | { kind: "range"; from: string; to: string }
  | { kind: "prefix" | "suffix"; value: string }
  | { kind: "bound"; operator: "lt" | "lte" | "gt" | "gte"; value: string }
  | { kind: "all" };

export interface DateRange {
  from: string;
  to: string;
}

export interface NormalisedDI {
  gtin: string;
  indicator: string;
  itemReference: string;
}

export type Source = "code" | "moreCode" | "product";
export type SpanRole =
  | "model"
  | "di"
  | "lot"
  | "serial"
  | "manufacture"
  | "expiry"
  | "all"
  | "software"
  | "restriction"
  | "distribution"
  | "context"
  | "unparsed";
export interface Span {
  source: Source;
  start: number;
  end: number;
  role: SpanRole;
  label: string;
}

export interface ScopeRestriction {
  kind:
    | "expiry-status"
    | "labeling"
    | "market"
    | "batch-cutoff"
    | "inventory-identifier";
  wording: string;
  lot?: string;
}

export interface RecallScope {
  models: string[];
  udiDIs: NormalisedDI[];
  hibcDIs?: string[];
  lots: IdentifierRule[];
  serials: IdentifierRule[];
  manufactureDates?: DateRange[];
  expiryDates?: DateRange[];
  distributionDates?: DateRange[];
  software?: string[];
  restrictions?: ScopeRestriction[];
  allUnits: boolean;
}

export interface CodeSpec {
  models: string[];
  udiDIs: NormalisedDI[];
  hibcDIs?: string[];
  lots: IdentifierRule[];
  serials: IdentifierRule[];
  mfgDateRange?: DateRange;
  expiryDateRange?: DateRange;
  allUnits: boolean;
  spans: Span[];
  unparsed: Span[];
  confidence: Coverage;
  scopes?: RecallScope[];
}

export type DeviceStatus =
  "In service" | "Sequestered" | "Remediated" | "Retired";
export interface Device {
  id: string;
  assetTag: string;
  model: string;
  serial: string;
  lot: string;
  mfgDate: string;
  di: string;
  packagingDIs: string[];
  manufacturer: string;
  manufacturerAliases: string[];
  family: string;
  departmentId: string;
  department: string;
  assignee: string;
  location: string;
  status: DeviceStatus;
  activeRecalls: string[];
  updatedAt: string;
}

export type Tier = "exact" | "probable" | "possible" | "excluded";
export type Decision = "pending" | "confirmed" | "dismissed";
export interface Evidence {
  role: SpanRole | "identity" | "review";
  message: string;
}
export interface Match {
  device: Device;
  tier: Tier;
  evidence: Evidence[];
  decision: Decision;
}

export type CampaignState = "opening" | "open" | "closing" | "closed";
export type Remedy =
  | "removed"
  | "repaired"
  | "software-updated"
  | "returned-to-vendor"
  | "not-found-escalated";
export interface CampaignItem {
  device: Device;
  taskKey: string;
  locatedAt: string;
  sequesteredAt: string;
  remedy: Remedy | "";
  note: string;
  verifiedBy: string;
  verifiedAt: string;
}
export interface Campaign {
  id: string;
  recallNumber: string;
  reportDate: string;
  projectKey: string;
  state: CampaignState;
  parentKey: string;
  openedAt: string;
  closedAt: string;
  items: CampaignItem[];
}
