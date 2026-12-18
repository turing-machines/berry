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

## Second round: learning at every reading

After the three paper Gates games of `c2e8def`, the seat was changed again and debugged on
tunnel and boulder only. The ants in those Gates games held the load 86–98% of the time while it
moved in 5–35% of it, and their rules were revised once or twice an hour. The developer had seen
those games, and nothing below names anything about an arena.

| Game | Task | Commit | What it showed | Change |
| --- | --- | --- | --- | --- |
| `20261218T103436Z-051c39` | tunnel, 20 min | `407f620` | The interpreter learns a worth for each direction at every reading and most rule sets used it. The load moved in 6–9% of held readings: rules waited for enough lifters in view, a condition that was false in every reading because an ant sees only the ants close to it. 15.4% of the way. | The reviser is told how often each condition held, and that the lifters condition counts only ants in view. |
| `20261218T110114Z-d2838c` | tunnel, 20 min | `485bdfc` | No rule set waited for that condition. The load moved in 22–27% of held readings, back and forth: the travel of one window was undone by the next, and one revision per ant. 14.8% of the way. | Travel carries its sign, so windows that undo each other earn nothing together; an ant whose load gets nowhere over two windows revises. The reviser is told that the learner knows what moves, not where the load must go. |
| `20261218T112759Z-50486e` | tunnel, 20 min | `efac240` | Signed travel shows the back and forth in every ant, and one revision was undone. The load moved in 13–19% of held readings. 15.7% of the way. | none |
| `20261218T115336Z-2560b5` | boulder, 10 min cap | `efac240` | Same version on a second task: success in 160 s. | none |

The three tunnel games gave 15.4%, 14.8% and 15.7% of the way, against 14% and 10.2% in the first
round: learning at every reading made the load move more often but did not move it farther on
this task. `efac240` is the version played on paper Gates after this round, unchanged between
its games.

## Third round: a measure the model writes

The exam of `efac240` gave 59.9% with one gate cleared, 42.4% and 43.3%. In that version the
developer had fixed what the learner rewards: speed along a direction. The task reaches an ant
only through its model, so in `ba6acc6` the model writes a measure from quantities the ant
senses, and the learner credits the way the ant moved with the measure's change at every
reading. Debugged on tunnel and boulder only.

| Game | Task | Commit | What it showed | Change |
| --- | --- | --- | --- | --- |
| `20261218T152116Z-8fc1c0` | tunnel, 20 min | `ba6acc6` | Every ant wrote a measure from the task text, mostly holding, distance from its start, walls on both sides and nearness of the load. Measures spread with the rules: four distinct at the end. The load still went back and forth. 18.4% of the way. | none |
| `20261218T154725Z-dfe3f2` | boulder, 10 min cap | `ba6acc6` | Same version on a second task: success in 292 s. | none |

`ba6acc6` is the version played on paper Gates after this round, unchanged between its games.
The comparison of ants' rules still uses the load's travel, which the developer chose; only the
learner's measure is the model's.

## Fourth round: learning without a measure to learn from

The exam of `ba6acc6` gave 42.7%, 51.1% and 33.5%. In `c38db4a` the interpreter learns what
moving each way does to every quantity the ant senses, is drawn to places it has seldom been and
to moves it cannot yet predict, and uses the model's measure only to weigh those outcomes.
Debugged on tunnel and boulder only; not played on paper Gates.

| Game | Task | Commit | What it showed | Change |
| --- | --- | --- | --- | --- |
| `20261218T191640Z-975530` | tunnel, 20 min | `c38db4a` | Every rule set used the learned direction. The load moved in about 13% of held readings, less than the 22–27% of the version that rewards going where the ant pulls, still back and forth, and not at all in the last three minutes. The eight directions ended nearly equal in worth for every ant. 16.5% of the way. | none |
| `20261218T194243Z-bd2302` | boulder, 10 min cap | `c38db4a` | Success in 282 s. | none |

Across the four rounds the tunnel games gave 10–18% of the way whatever the learner was. What
moved a load in these games was ants pulling the way the load already went; each ant choosing
its own direction, by any rule, leaves fewer than the required lifters pulling one way.

## Fifth round: agreeing on a way, and what a replay showed

Debugged on tunnel only; not played on paper Gates.

| Game | Task | Commit | What it showed | Change |
| --- | --- | --- | --- | --- |
| `20261218T214534Z-acf963` | tunnel, 20 min | `c5ca4c2` | Ants showed the way they pulled and what it was worth to them. That worth was below zero whenever the load stood, so neighbours were pushed off one another's ways. 7.0% of the way. | An ant shows its way as a vote and whether it is going that way. |
| `20261218T221148Z-78ddf0` | tunnel, 20 min | `a656095` | The votes ants heard settled on one way each, and the load still moved in about 8% of held readings. 15.1% of the way. A replay of the world showed why: the load was carried in every tick, by nine or ten ants, and touched a wall in 73–100% of them, in a corner away from the tunnel. | An ant that holds the load and meets a wall shows which way it lies, and that is passed along the load. |
| `20261218T223845Z-5bbea7` | tunnel, 20 min | `de0df13` | Carried in every tick and touching a wall in 80–97% of them; the load went round the near end of the arena along its walls and never beyond a third of the way to the tunnel. 15.0% of the way. | none |

What the replays establish. In the tunnel games the team never lacked lifters or agreement: the
load was carried all the time. It lacked a way that stays the same. An attached ant's body turns
with the load (`ant_env.py`: its heading follows the load's angle), so a direction an ant has
learned, or a neighbour's vote, is a direction on the load, not in the arena, and the load turned
more than two full turns in these games. Nothing in this seat gives an ant a direction that holds
still while the load turns, or a memory of where it saw walls. The measurements in the earlier
rounds counted "held and not moving" as a failure to pull together; the replay shows it was the
load held against a wall.

