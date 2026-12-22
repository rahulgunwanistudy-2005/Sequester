export const schema = {
  recall: `CREATE TABLE IF NOT EXISTS recall (
    number VARCHAR(24) PRIMARY KEY, event_id VARCHAR(32) NOT NULL, classification VARCHAR(12) NOT NULL,
    status VARCHAR(64) NOT NULL, firm VARCHAR(255) NOT NULL, product TEXT NOT NULL,
    code MEDIUMTEXT NOT NULL, more_code MEDIUMTEXT NOT NULL, reason TEXT NOT NULL, report_date CHAR(10) NOT NULL,
    initiation_date CHAR(10) NOT NULL, distribution TEXT NOT NULL, raw_json JSON NOT NULL,
    revision CHAR(64) NOT NULL, changed_at CHAR(24) NOT NULL, fetched_at CHAR(24) NOT NULL,
    INDEX report_feed (report_date, number), INDEX graph_delta (changed_at, number)
  )`,
  recall_parse: `CREATE TABLE IF NOT EXISTS recall_parse (
    number VARCHAR(24) PRIMARY KEY, parser_version INT NOT NULL, revision CHAR(64) NOT NULL,
    spec_json JSON NOT NULL, coverage VARCHAR(10) NOT NULL, parsed_at CHAR(24) NOT NULL
  )`,
  device_index: `CREATE TABLE IF NOT EXISTS device_index (
    generation CHAR(36) NOT NULL, object_id VARCHAR(32) NOT NULL, asset_tag VARCHAR(128) NOT NULL,
    serial VARCHAR(128) NOT NULL, lot VARCHAR(128) NOT NULL, model_key VARCHAR(128) NOT NULL,
    di VARCHAR(14) NOT NULL, package_ref VARCHAR(12) NOT NULL, firm VARCHAR(255) NOT NULL,
    data JSON NOT NULL, PRIMARY KEY (generation, object_id),
    INDEX asset (generation, asset_tag), INDEX serial (generation, serial), INDEX lot (generation, lot),
    INDEX model (generation, model_key), INDEX di (generation, di), INDEX package_ref (generation, package_ref),
    INDEX firm (generation, firm)
  )`,
  device_identity: `CREATE TABLE IF NOT EXISTS device_identity (
    generation CHAR(36) NOT NULL, kind VARCHAR(12) NOT NULL, value_key VARCHAR(255) NOT NULL,
    object_id VARCHAR(32) NOT NULL, PRIMARY KEY (generation, kind, value_key, object_id)
  )`,
  match_result: `CREATE TABLE IF NOT EXISTS match_result (
    number VARCHAR(24) NOT NULL, run_id CHAR(36) NOT NULL, object_id VARCHAR(32) NOT NULL,
    tier VARCHAR(10) NOT NULL, data JSON NOT NULL, proof CHAR(64) NOT NULL,
    PRIMARY KEY (number, run_id, object_id), INDEX tier (number, run_id, tier)
  )`,
  match_run: `CREATE TABLE IF NOT EXISTS match_run (
    number VARCHAR(24) PRIMARY KEY, run_id CHAR(36) NOT NULL, revision CHAR(64) NOT NULL,
    generation CHAR(36) NOT NULL, matched_at CHAR(24) NOT NULL
  )`,
  decision: `CREATE TABLE IF NOT EXISTS decision (
    number VARCHAR(24) NOT NULL, object_id VARCHAR(32) NOT NULL, proof CHAR(64) NOT NULL,
    decision VARCHAR(12) NOT NULL, actor VARCHAR(128) NOT NULL, at CHAR(24) NOT NULL,
    PRIMARY KEY (number, object_id)
  )`,
  campaign: `CREATE TABLE IF NOT EXISTS campaign (
    id VARCHAR(24) PRIMARY KEY, state VARCHAR(12) NOT NULL, jira_parent_key VARCHAR(32) NOT NULL DEFAULT '',
    project_key VARCHAR(32) NOT NULL, actor VARCHAR(128) NOT NULL, opened_at CHAR(24) NOT NULL,
    closed_at CHAR(24) NOT NULL DEFAULT '', prepared BOOLEAN NOT NULL DEFAULT FALSE, INDEX parent_issue (jira_parent_key)
  )`,
  campaign_item: `CREATE TABLE IF NOT EXISTS campaign_item (
    campaign_id VARCHAR(24) NOT NULL, object_id VARCHAR(32) NOT NULL, department_id VARCHAR(32) NOT NULL, proof CHAR(64) NOT NULL,
    task_key VARCHAR(32) NOT NULL DEFAULT '', device JSON NOT NULL, located_at CHAR(24) NOT NULL DEFAULT '',
    sequestered_at CHAR(24) NOT NULL DEFAULT '', remedy VARCHAR(32) NOT NULL DEFAULT '', note TEXT NOT NULL,
    verified_by VARCHAR(128) NOT NULL DEFAULT '', verified_at CHAR(24) NOT NULL DEFAULT '',
    PRIMARY KEY (campaign_id, object_id), INDEX child_issue (task_key), INDEX object_campaign (object_id, campaign_id)
  )`,
  graph_sync: `CREATE TABLE IF NOT EXISTS graph_sync (
    connection_id VARCHAR(128) PRIMARY KEY, active BOOLEAN NOT NULL, cursor_at CHAR(24) NOT NULL DEFAULT '',
    cursor_number VARCHAR(24) NOT NULL DEFAULT '', last_run_at CHAR(24) NOT NULL DEFAULT '',
    objects_sent INT NOT NULL DEFAULT 0, error TEXT NOT NULL
  )`,
  audit: `CREATE TABLE IF NOT EXISTS audit (
    id VARCHAR(191) PRIMARY KEY, at CHAR(24) NOT NULL, actor VARCHAR(128) NOT NULL,
    action VARCHAR(64) NOT NULL, target VARCHAR(191) NOT NULL, before_json JSON,
    after_json JSON, status VARCHAR(16) NOT NULL, result_json JSON,
    INDEX audit_at (at)
  )`,
  settings: `CREATE TABLE IF NOT EXISTS settings (name VARCHAR(96) PRIMARY KEY, value_json JSON NOT NULL)`,
};
