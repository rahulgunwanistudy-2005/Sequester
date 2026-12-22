# Sequester

A recall workbench for hospital clinical engineering teams in Jira Service Management. Sequester reads public FDA device enforcement notices, checks lot, serial and manufacture-date rules against JSM Assets, and gives staff a device-by-device checklist for an approved recall campaign.

## Where it fits

Hospitals can already buy recall management. ECRI [announced equipment matching in 2016](https://24x7mag.com/standards/fda-updates/recalls/updated-recall-management-tool-pairs-alerts-hospital-equipment-inventory), and [Staritas](https://staritas.com/recall-management/) sells a recall management service today. Sequester is for teams that already keep equipment in JSM Assets. It works from the public FDA feed inside Jira, and shows the source words behind every match.

## Try it on Jira

**Release status.** The app builds and the local workflow has been tested. A registered Forge app, an installation link, a first-site test and a second-site install are pending. The all-zero app ID in [manifest.yml](manifest.yml) is a registration placeholder.

1. Install Sequester from the Forge sharing link once it is available.
2. In Atlassian Admin, open **Connected apps → Sequester → Connections** and connect **FDA device recalls**.
3. In Jira administration, open **Sequester setup**. Choose a JSM project with standard issues and subtasks, then choose **Create demo hospital**. Refresh until the seed job finishes.
4. Open **Apps → Sequester** and select a notice with exposure. Read the FDA text and compare exact, probable and outside-rule rows. Confirm the equipment hold to open a campaign.
5. Look up any Z-number from [openFDA device enforcement](https://api.fda.gov/device/enforcement.json?limit=5&sort=report_date%3Adesc). The app retrieves the notice and queues a match against your local inventory.
6. Copy a seeded asset tag from the campaign, then ask **Sequester Desk** to check its recall status. Open the Jira issue panel, complete the checklists, and export the campaign CSV.

For the customer portal, create a **Report a device problem** request type on the test service project, copy its numeric ID into Sequester setup, then submit a test request. The customer panel appears on the request details screen.

## Local verification

```sh
npm ci
npm run typecheck
npm run lint
npm run test:coverage
npm run build
npm run check:manifest
npm run corpus:report
npm run bench:match
npm run dev
```

The browser preview uses a small capture of real public FDA records and simulated equipment and Jira work. Its actions modify browser session data. The preview module is discarded from the production build. Append `?surface=admin`, `?surface=issue`, `?surface=portal` or `?surface=swatches` to the local URL to inspect those surfaces.

To deploy, install a current Forge CLI and supported Node.js release. Sign in to Forge and register Sequester as a new app. After registration, run `npm run build`, `forge lint`, `forge deploy -e development`, and `forge install -p jira -s <site>.atlassian.net -e development`. Run [hosted QA](docs/QA.md) and follow Atlassian's distribution instructions to generate the install link. [Forge getting started](https://developer.atlassian.com/platform/forge/getting-started/), [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/).

## How it works

```mermaid
flowchart LR
  FDA[Public openFDA API] --> Poll[Forge queue and scheduled poll]
  Poll --> SQL[Forge SQL recall cache]
  SQL --> Parser[Deterministic reader]
  Assets[JSM Assets] --> Index[Equipment index]
  Parser --> Evidence[Evidence matcher]
  Index --> Evidence
  Evidence --> UI[Jira register and issue panel]
  UI --> Review[Human review]
  Review --> Audit[Write-ahead audit]
  Audit --> Assets
  Audit --> Jira[Jira campaigns and subtasks]
  Jira --> Gate[Verified disposition gate]
  SQL --> Graph[Teamwork Graph connector]
  Graph --> Search[Rovo Search and Chat]
  Index --> Desk[Portal and Sequester Desk]
```

- **Forge SQL** stores recall revisions, parsed scope, indexed equipment identities, review decisions, campaign checklists and the audit trail. Assets is the equipment source of truth.
- **Async Events and scheduled triggers** page the FDA feed, sync Assets and process holds and campaign writes. Realtime sends an installation-local refresh signal.
- **Jira and JSM Custom UI** surface the recall register, issue panel, setup page and customer request status. The close gate requires a locate or escalation record, a hold, a remedy and verification for every device.
- **Teamwork Graph** receives public FDA notices as `atlassian:document` objects with `ATLASSIAN_WORKSPACE` permissions. Each installation's connector advances its delta cursor after the SDK accepts the batch. [Atlassian connector docs](https://developer.atlassian.com/platform/forge/manifest-reference/modules/teamwork-graph-connector/).
- **Sequester Desk** uses Forge actions to check local asset status, list notices, explain evidence and queue a confirmed campaign. The connector and its action layer serve different data.

## Measured results

The reader is deterministic. It either accounts for a notice in full or sends it to a person with the unread words marked. Only a full reading can produce an exact match.

On **40 FDA notices it had never seen**, labelled by hand before looking at its output:

- It read **19 (47.5%)** in full and sent the rest to review.
- The DI, lot and serial scope was correct in **all 19** full readings. Six had a missing or extra model name.
- Across a wider draw of **326 unseen recall events**, it read **150 (46.0%)** in full.

| Field, all 40 notices | Precision | Recall |
| --------------------- | --------: | -----: |
| Model / catalogue     |     90.3% |  75.7% |
| UDI-DI                |    100.0% |  50.7% |
| Lot                   |     99.2% | 100.0% |
| Serial                |     65.0% |  55.8% |

Serial errors came from partial readings, which cannot trigger an exact match. The target of 85% full readings is not met. On the 1,500 notices used to develop the parser it reads 62.9%, up from 12.8% for the first version. [Method, samples and earlier results](corpus/README.md).

The local benchmark processed **5,000 devices** in a **6.95 ms median** and **9.13 ms p95** over 20 measured runs. It measures the in-memory matcher. Hosted SQL, queue latency, Assets writes and end-to-end timing require a site test.

## Data and boundaries

The only external backend egress is `https://api.fda.gov` for public US recall notices. This external fetch makes Sequester ineligible for Runs on Atlassian. Inventory and department data stay in the Atlassian installation. The graph receives **only public FDA notices** and no inventory, department records, or patient data. Sequester does not request or process patient data. Keep patient identifiers out of equipment labels and notes.

A partial reading, conflicting identity, unrecorded packaging correspondence, or a condition the equipment index cannot verify requires human review. Possible matches stay outside actions. Review ambiguous notices against manufacturer's instructions and hospital procedures. The public enforcement feed updates weekly and does not track the lifecycle of a recall. [openFDA device enforcement data](https://open.fda.gov/apis/device/enforcement/), [GAO report on medical device recall oversight](https://www.gao.gov/products/gao-26-107619).

MIT licensed. [Licence](LICENSE).
