# Debugging the shared-rules seat

The `--culture` seat was built and debugged on the tunnel and boulder tasks only. Each game was
read link by link: do the ants have rules, does the measure agree across ants, are revisions
single changes with a stated expectation, do rules spread, do the ants come to share rules. No
change was made for what a game's outcome was, and none names anything about an arena. The
commit that adds this file is the version played on paper Gates afterwards, unchanged between
its games.

| Game | Task | What it showed | Change |
| --- | --- | --- | --- |
| `20261217T205629Z-2ee00f` | tunnel, 20 min | All ten ants wrote rules and held the load 79–95% of the time. Three ants scored zero while carrying with the rest: new ground from an ant's own start reads zero for an ant the load moves towards. Fifteen adoptions, but ten different rule sets at the end: every ant revised whenever the load rested. | Score is the load's travel within the window. An ant joins the larger group of rules around it. Ants take turns to revise. |
| `20261217T212251Z-69bbab` | tunnel, 20 min | Scores agree across ants window by window. Rule sets fell from ten to three, the largest followed by five ants. Revisions were single changes with a stated expectation. | none |
| `20261217T214803Z-5e24ef` | boulder, 15 min cap | Same version on a second task: success. | none |

Not verified in a live game: the undoing of a revision. No revision in these games earned less
than the rules before it.

Paper Gates had been played eight times with other seats before this work, so the developer
knew where teams stall there.
