# FDA device enforcement corpus

`raw.jsonl` contains 1,500 public notices projected onto the fields Sequester reads. The 21 December 2026 IST capture retained the newest 1,500 notices from a two-year report-date query. The corpus includes repeated notices from the same recall event and long continuation fields. [Source query](https://api.fda.gov/device/enforcement.json?search=report_date%3A%5B20241221%20TO%2020261220%5D&sort=report_date%3Adesc&limit=1).

## Current parser on unseen notices

Parser v5 was frozen and committed first. The labels were then written from the FDA text, before any prediction for this sample was viewed.

| November 2024–February 2025 | Notices | v4 full |     **v5 full** | v5 partial | v5 unparsed |
| --------------------------- | ------: | ------: | --------------: | ---------: | ----------: |
| Annotated                   |      40 |      19 |  **19 (47.5%)** |         19 |           2 |
| All sampled events          |     326 |     149 | **150 (46.0%)** |        164 |          12 |

v5 added support for layouts found in the July–October sample. That raised the July–October score and left this sample almost unchanged, so the v5 changes did not generalise. The higher score here than in July–October reflects different notices.

The labels support all **19** full classifications. The DI, lot and serial scope matched the label in all 19. **13 of 40** notices agreed across every scored field. The other six full readings differed only in model names: five missed a model printed in the product description and one added words from it. The parser read 19 of the 34 notices annotated as fully interpretable.

| Field                       | Precision | Recall | Reference values |
| --------------------------- | --------: | -----: | ---------------: |
| Model or catalogue          |     90.3% |  75.7% |               74 |
| UDI-DI                      |    100.0% |  50.7% |               73 |
| Lot rule or value           |     99.2% | 100.0% |              127 |
| Serial rule or value        |     65.0% |  55.8% |              163 |
| Manufacture date            |    100.0% | 100.0% |                1 |
| Expiry date                 |    100.0% |  80.0% |                5 |
| Additional typed conditions |    100.0% |  33.3% |                3 |

These scores include partial readings, which cannot produce an exact match. The largest gaps are model/DI/serial values joined by slashes, serial suffixes that continue a prefix, and serials that describe an associated system.

## Earlier first-pass results

| Evaluation                            | Notices | Parser v1 full | Prior version full | Frozen version full | Partial | Unparsed |
| ------------------------------------- | ------: | -------------: | -----------------: | ------------------: | ------: | -------: |
| March–June 2025, annotated            |      40 |      8 (20.0%) |      v2 18 (45.0%) |   **v3 18 (45.0%)** |      21 |        1 |
| March–June 2025, all sampled events   |     300 |     60 (20.0%) |     v2 115 (38.3%) |  **v3 116 (38.7%)** |     166 |       18 |
| July–October 2025, annotated          |      40 |      7 (17.5%) |      v3 13 (32.5%) |   **v4 14 (35.0%)** |      25 |        1 |
| July–October 2025, all sampled events |     277 |     43 (15.5%) |     v3 111 (40.1%) |  **v4 116 (41.9%)** |     148 |       13 |

The July–October labels support all **14** full classifications. **12 of 40** notices were fully read and agreed across every scored field. The two remaining full reads included extra product-description model tokens. Those tokens stayed outside the actionable clauses in both cases. The parser read **14 of the 34** notices annotated as fully interpretable. The broad result measures parser classifications. Manual accuracy was measured on the 40-notice subset, which is included in the broad set.

### July–October field scores

| Field                       | Precision | Recall | Reference values |
| --------------------------- | --------: | -----: | ---------------: |
| Model or catalogue          |     93.1% |  91.8% |               73 |
| UDI-DI                      |    100.0% |  66.7% |               51 |
| Lot rule or value           |     97.2% |  88.6% |               79 |
| Serial rule or value        |     64.3% |  31.7% |              142 |
| Manufacture date            |    100.0% | 100.0% |                8 |
| Expiry date                 |    100.0% |  80.0% |                5 |
| Distribution date           |         — |   0.0% |                1 |
| Additional typed conditions |         — |   0.0% |                3 |
| All units                   |    100.0% | 100.0% |                2 |

Field scores are micro-averaged over unique values per notice. The comparison treats a serial range as one rule. Scoring compares the sets of extracted fields. Software release values and the associations between fields are outside this aggregate score. Association checks run separately in [parser regression tests](../tests/parser-corpus.test.ts). A full classification requires a scoped identity and readable eligibility criteria. Software, expiry, distribution, and other conditions unavailable in inventory evidence can still require manual review before acting.

The largest observed gaps were serials grouped under multiple models or paired with lots and phone operating systems, alternate DI labels and spacing, and scope expressed in prose about date windows or configuration. The 85% target remains open.

## Sampling and labels

The March–June and July–October captures were retrieved on 21 December 2026 IST. The March–June window contained 782 public notices. The July–October window contained 734. For each window, the draw excluded events in the development corpus and earlier annotated samples. The July–October draw also excluded all 300 events in the March–June event draw. Each remaining event contributed one notice.

Selection used Python 3.12 `random.Random` with seed `274156` for March–June and `811629` for July–October. Sort event IDs as strings, sort the notices in each event by recall number, and call `choice` once per event. For the annotated subset, retain notices with up to 900 characters of code text and 800 characters of product text, and an empty continuation. In the same RNG sequence, use `sample` to choose 40 of the eligible rows. The caps produced 225 eligible rows in March–June and 209 in July–October. There were no length caps or class quotas for the event draws.

- March–June contains 38 Class I, 260 Class II and 2 Class III events. The annotated sample contains 7 Class I and 33 Class II notices. [FDA source query](https://api.fda.gov/device/enforcement.json?search=report_date%3A%5B20250301%20TO%2020250630%5D&sort=report_date%3Aasc&limit=1000).
- July–October contains 40 Class I, 229 Class II and 8 Class III events. The annotated sample contains 8 Class I, 31 Class II and 1 Class III notice. [FDA source query](https://api.fda.gov/device/enforcement.json?search=report_date%3A%5B20250701%20TO%2020251015%5D&sort=report_date%3Aasc&limit=1000).

- November–February contains 37 Class I, 281 Class II and 8 Class III events. The annotated sample contains 4 Class I and 36 Class II notices, drawn with seed `530917` under the same caps from 244 eligible rows. The window was retrieved on 22 December 2026 IST and excludes every event in the files above. The labels are internal annotations made by the parser's author. [FDA source query](https://api.fda.gov/device/enforcement.json?search=report_date%3A%5B20241101%20TO%2020250228%5D&sort=report_date%3Aasc&limit=1000).

The evaluator derives its earlier annotated subsets from `fresh-labels.json` and `final-labels.json` and the notice text in `fresh-events.jsonl` and `final-events.jsonl`. These references were transcribed from the source after freezing each parser and before consulting predictions. They are internal annotations. The frozen parser sources were fingerprinted with `shasum -a 256 src/services/parser/*.ts src/services/gs1/*.ts | shasum -a 256`. The checksums were `6ce0ec1d8dc4d1d062fbeb409870349f46893285bf382be72e0ddee79c03455e` for v3, `918bb6fa865c83dfd0d543c451cd6a54b834fc5e8999fa9dd20c7c3e89817abb` for v4 and `01be5c1799e7b85e8219fc00bd14d9b6acf50cb5231953786cf68df6603c2cee` for v5.

## Development reruns

| Sample                         | Original parser full |      Current full |
| ------------------------------ | -------------------: | ----------------: |
| Development corpus             |    192/1,500 (12.8%) | 944/1,500 (62.9%) |
| Original annotated 30          |         4/30 (13.3%) |     26/30 (86.7%) |
| Challenge 29                   |         6/29 (20.7%) |     21/29 (72.4%) |
| Previous holdout 30            |         7/30 (23.3%) |     26/30 (86.7%) |
| March–June annotated 40        |         8/40 (20.0%) |     30/40 (75.0%) |
| March–June entire event draw   |       60/300 (20.0%) |   138/300 (46.0%) |
| July–October annotated 40      |         7/40 (17.5%) |     22/40 (55.0%) |
| July–October entire event draw |       43/277 (15.5%) |   124/277 (44.8%) |

The 30 original manual references and 120 narrow templates are in `labelled.json`. The challenge and previous holdout were drawn one per event using seeds `947251` and `269183`. The challenge scored 13/29 (44.8%) on its first v2 pass and was used for tuning. The previous holdout scored 17/30 (56.7%) on its first v2 pass and 18/30 (60.0%) after audit. The March–June sample informed v4 after its frozen v3 score was recorded, and the July–October sample informed v5 after its frozen v4 score was recorded. The development table contains post-tuning results.

Run `npm run corpus:report` to reproduce current coverage and field metrics from the bundled data. To capture a new public date window, use `npm run corpus:pull -- YYYYMMDD YYYYMMDD path/to/new.jsonl`.
