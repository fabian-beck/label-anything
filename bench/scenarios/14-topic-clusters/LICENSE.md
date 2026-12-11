# Scenario 14 — data licenses

| Data | Source | License | Attribution |
|---|---|---|---|
| `view.json`: positions of the dots, the cloud's points and the printed names, and the topic names, as digitized by `digitize.py` | a screenshot of a topic view of hotel reviews ("Hotel: Negative Outlier Topics"), supplied by the project's maintainer on 2026-12-11 | measurements read off the screenshot and the short topic names it prints; contributed with the screenshot | The view and its topic names: the project's maintainer. |

The topics that fill the place of the view's statement panel (`MADE_UP` in `build.py`: dots
and names) are made up for this benchmark and are no part of the view.

Committed (about 40 KB), since there is nothing to fetch. `digitize.py` documents how the
values were read; it needs the screenshot, which is not part of the repository. No text of
a review is in the data: the statements and the review the screenshot shows in its sidebar
and panel are not read.
