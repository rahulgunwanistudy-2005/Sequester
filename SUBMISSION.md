# Sequester

**Category** · Apps for Specialized Industries  
**Bonus** · Best apps with Teamwork Graph integration  
**Tagline** · Find the equipment affected by an FDA recall and track the hospital's response in Jira Service Management.

**Before publishing** · Draft. Add the install link, the public video and the hosted test results, then delete this line.

## Inspiration

The FDA published 706 device enforcement records between October 1 and December 22, 2026. Many bury the affected lots and serials in a paragraph of free text. Someone in clinical engineering has to read that paragraph, work out which of the hospital's devices it covers, find them, and prove each one was dealt with.

Device enforcement records vary. Some list a lot or serial, while others use dates, product restrictions or packaging identifiers that need human interpretation. [openFDA count for the date range](https://api.fda.gov/device/enforcement.json?search=report_date%3A%5B20261001%20TO%2020261222%5D&limit=1).

When a device notice lands, clinical engineering has to identify which equipment fits the notice and where it is. The notice identifies equipment by model, lot, serial, manufacture date or UDI. The hospital organises the same equipment by asset tag and department. A recall campaign needs evidence that affected devices were handled. The US Government Accountability Office describes manufacturers, hospitals and other users as participants in carrying out device corrections and removals. [GAO medical device recall oversight report](https://www.gao.gov/products/gao-26-107619).

Recall management products already exist. ECRI [announced equipment matching in 2016](https://24x7mag.com/standards/fda-updates/recalls/updated-recall-management-tool-pairs-alerts-hospital-equipment-inventory) and [Staritas](https://staritas.com/recall-management/) sells a service today. Sequester serves teams that already track equipment and work in Jira Service Management. It puts the notice, the evidence, the hold and the sign-off in one place, and it never hides what it could not read.

## What it does

Sequester reads US FDA device enforcement notices and matches them against equipment held in JSM Assets. A user can open a recall from the register or enter any FDA Z-number to fetch its notice. The Reading displays the original text, underlines the identifiers the parser used, and marks unread sections for review. Exposure by department shows the assets that match, that need a person to review, and that fall outside the published rules. Each row carries its evidence. An affected lot and a recorded identity can produce an exact match. A missing lot or an inferred case-to-each packaging relationship requires review. A manufacturer and product family match alone stays outside the action set.

After a reviewer confirms the hold, Sequester queues the native Assets update and creates the Jira campaign and department subtasks with the equipment list. The issue panel gives reviewers a place to record location or escalation, remedy, and verification. The campaign closes after every device has a disposition and a verifier. An unresolved escalation stays on hold. Staff can export the evidence as CSV. The portal looks up the equipment by tag, and Sequester Desk retrieves local status and match evidence in Rovo.

## How we built it

Sequester meets Codegeist's technology requirement through Atlassian Forge, Jira Service Management Assets, Jira work items, and Custom UI for the Jira and JSM surfaces. Forge SQL stores cached notices, parse revisions and the indexed equipment snapshot. Async Events handle FDA polling, equipment sync, matching and write operations. Realtime invalidates UI data when work advances. The matching path uses a tokenizer and deterministic rules. It validates GS1 check digits, normalises DIs to GTIN-14 and distinguishes a recorded DI from a packaging-level inference. A write-ahead audit records intent and completion around native Assets and Jira writes.

For the Teamwork Graph integration, the Forge `graph:connector` maps the public enforcement notices to `atlassian:document` objects with a source link, recall class, reason, identifiers and distribution. The connector declares mirror fidelity, supports incremental sync and uses `ATLASSIAN_WORKSPACE` permissions. Rovo Search and Chat can surface Document objects after successful indexing. Sequester Desk separately uses Forge actions for site-local equipment checks. The graph receives only public FDA notices. Hospital inventory, departments and patient data stay out of the graph. The only external backend fetch is to the public openFDA API, so Sequester does not qualify for Runs on Atlassian. [Atlassian Graph connector](https://developer.atlassian.com/platform/forge/manifest-reference/modules/teamwork-graph-connector/), [Rovo indexed object types](https://developer.atlassian.com/platform/teamwork-graph/object-types/#indexed-object-types-in-rovo-search-and-chat).

## Challenges and results

The parser keeps catalogue numbers, DIs, and lots or serials in their own product rows. The reader highlights software, expiry and labeling conditions for a person to verify when inventory cannot establish them. FDA free text is harder than it looks, so we measured it. We froze the parser, hand-labelled 40 notices it had never seen, and only then looked at its answers. It read 19 (47.5%) in full. In all 19 the DI, lot and serial scope was correct; six had a missing or extra model name. The rest went to a person with the unread words marked, and those can never produce an exact match. Across 326 unseen events it read 150 (46.0%) in full.

We also learned that our last round of parser work did not generalise: it raised the score on the notices we studied and left the unseen score where it was. Serial numbers in partial readings are the weakest field, at 65.0% precision and 55.8% recall. [Corpus methodology and results](corpus/README.md).
