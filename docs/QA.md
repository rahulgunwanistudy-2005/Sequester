# Verification checklist

## Local

- [x] TypeScript strict, ESLint, production build and offline Forge manifest validation.
- [x] GS1 and numeric interval property checks, parser, matcher and checklist unit tests.
- [x] FDA corpus report, event-disjoint evaluation, and 5,000-device in-memory benchmark.
- [x] Regression checks for FDA continuation boundaries, multi-product identity and lot associations, HIBC DIs, and explicit software restrictions.
- [x] Chromium preview in light, dark and mobile layouts. Looked up a captured recall, applied a simulated hold, checked portal and issue surfaces, verified the close gate, exported CSV, and checked setup.
- [x] Authenticated `forge lint` after registration.

The local browser preview uses public notice fixtures instead of hosted Atlassian services. It verifies the controls and visual states.

## Live site, 23 December 2026

Run in the Forge development environment on a Jira Service Management site, using recall Z-0642-2027.

- [x] Created the Assets schema with its four object types, and the demo hospital of 375 devices.
- [x] Polled openFDA and listed current notices in the register.
- [x] Opened a recall by typing its Z-number.
- [x] Matched the notice: 3 exact, 2 probable, 1 outside the rules.
- [x] Confirmed the hold. Assets showed **Recall status: Sequestered** and **Active recall: Z-0642-2027**.
- [x] Jira had one parent work item and three department subtasks. The campaign panel opened inside the work item.
- [x] The close gate stayed locked until all three devices were verified, one of them as not found and escalated.
- [x] Closing the campaign moved all four Jira work items to Done.
- [x] After closing, the customer portal still reported the escalated device as on hold.
- [x] The audit CSV export started a download.

Faults found on the live site and fixed: Assets reported no further results after 100 of 375 devices, Forge SQL refused bound page sizes, the Rovo agent read its user from the wrong context field, and the portal supplied no theme tokens.

## Still to check

- [ ] Confirm and dismiss a probable match on the live site.
- [ ] Connect the Teamwork Graph connector and find an indexed notice in Rovo Search.
- [ ] Install from a sharing link on a second, clean site.

[Forge spike record](adr/001-spikes.md).
