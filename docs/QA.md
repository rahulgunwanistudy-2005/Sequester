# Verification checklist

## Local

- [x] TypeScript strict, ESLint, production build and offline Forge manifest validation.
- [x] GS1 and numeric interval property checks, parser, matcher and checklist unit tests.
- [x] FDA corpus report, event-disjoint evaluation, and 5,000-device in-memory benchmark.
- [x] Regression checks for FDA continuation boundaries, multi-product identity and lot associations, HIBC DIs, and explicit software restrictions.
- [x] Chromium preview in light, dark and mobile layouts. Looked up a captured recall, applied a simulated hold, checked portal and issue surfaces, verified the close gate, exported CSV, and checked setup.
- [ ] Run the authenticated `forge lint` command after registration.

The local browser preview uses public notice fixtures instead of hosted Atlassian services. It verifies the controls and visual states. A hosted smoke test must exercise the actual Forge resolver, Assets, Jira, and Teamwork Graph.

## Development site and second-site distribution

1. Register the app under a new Sequester app ID, build, deploy to development and install into a test site with Jira, JSM Assets and Rovo.
2. In setup, verify the JSM project and its issue/subtask types. Create the SEQ schema. Poll the FDA and capture the last-poll time. Confirm a seed run creates objects in all four SEQ object types, then retry the seed and compare object counts.
3. Verify the recall register in light and dark themes. Look up a recent Z-number independently from openFDA. Inspect the Reading, an exact row, a probable row, and an excluded lot. Confirm a probable row and verify a subsequent evidence change invalidates the approval.
4. Confirm the hold. Check native Assets **Recall status** and **Active recall**, and check the parent issue and subtasks in Jira. Open the issue panel as an authorised reviewer. Check progress in a second tab.
5. As a logged-in portal customer, check the same tag from the configured request details screen. Check an unrecognized tag. Ask Sequester Desk for the same tag, then ask it to explain the match.
6. Check that close is blocked before disposition. Record evidence, complete the checklist, close, verify native Jira transitions and Assets status, then open the CSV. Verify a second close attempt produces no duplicate writes.
7. In Connected apps, connect the Graph module. Confirm accepted writes in setup and search for three public FDA notice IDs in Rovo Search. Disconnect and verify Graph cleanup.
8. Create a Forge sharing link and repeat the path on a second clean site with a separate install. Capture register, Reading, campaign, issue, portal, setup, native Assets and Rovo screenshots with the visible verification result. Preserve the install link and demo notice/asset IDs for the submission.

[Forge spike record](adr/001-spikes.md).
