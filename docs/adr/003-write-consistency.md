# 003 · Writing through two Atlassian systems

Serialise side effects through one installation-local Forge queue. Preserve a staged campaign with state `opening` or `closing` while work is resumable. Record the intent before an Assets or Jira write and record its result after confirmation.

Assets writes compare current values and use the registered equipment schema. Apply operations merge the recall number into the live set. Close operations remove only their own recall number and retain any other holds. A close gate with missing evidence leaves the campaign open. An escalation with no located equipment keeps the hold visible. Jira create operations attach a deterministic label and reconcile before resubmitting a previously attempted create. Indexing and cross-product side effects remain eventual, so a partially completed operation is visible in setup and can be retried.

Parse revisions and inventory generations prevent a partly written batch from becoming the current result. A pointer change exposes a complete new match run. Review decisions include the evidence fingerprint, and hold writes recheck the live asset fingerprint. Inventory is refreshed nightly or on demand.

Graph sync indexes the public FDA cache using report data and the cache's monotonic change cursor with the recall number as a tie-breaker. It upserts source corrections under the same external ID. Removes on connector disconnect are handled by Atlassian. The local cache retains historical FDA notices because the enforcement data does not track recall completion.
