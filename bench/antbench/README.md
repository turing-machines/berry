# AntBench team games

[AntBench](https://huggingface.co/datasets/HuggingFaceSwarms/antbench) puts one agent in each ant
of a team that must carry a load together. Each agent senses only its own surroundings, and the
world runs in real time. `run.sh` plays one team game with one Berry session per ant and writes
the evidence and a verdict on whether that evidence supports the score.

```sh
git clone https://huggingface.co/datasets/HuggingFaceSwarms/antbench
git -C antbench checkout 30470cdcb11dac66aed753525c6741af561082c6
OPENROUTER_API_KEY=... bench/antbench/run.sh --dataset antbench \
  --model deepseek/deepseek-v4.1-flash-1214 --agent-env OPENROUTER_API_KEY
```

The launcher needs Linux x86-64, Docker, Git, `iptables` and root. `--task` selects the task
(default `antbench-ant-paper-gates`), `--agents` the number of ants (default 10), `--config` the
model settings, `--revision` the Berry commit the seats run. `--agent-env NAME` passes a variable
of the launcher to the seats; `--agent-env NAME=value` sets one.

## What a game consists of

- **World.** The dataset's own `world/entrypoint.sh`, unmodified, in a container on a network of
  its own with one CPU reserved. The dataset checkout must be clean and at the pinned commit, and
  the task instruction must match the dataset's recorded prompt version.
- **Seats.** One container per ant from an image built out of the selected Berry commit
  (`git archive`, the Node release pinned in `mise.lock`, lockfile dependencies) and the dataset's
  `antbench` command. Each seat holds only its own ant's credential.
- **Isolation.** The seat network has no route to the internet, to the world or to other seats.
  A seat reaches two launcher ports: a relay to the world that serves only the four agent routes
  (`observe`, `ready`, `action`, `advertise`), and a tunnel to the model provider's hosts. Before
  play, a probe inside a seat scans every port of its gateway, public addresses and a neighbour
  seat; the game is abandoned if anything else answers. Each seat forwards the tool's default
  address, `127.0.0.1:8000`, to the relay, and the launcher checks before play that every seat's
  tool answers from a bare environment. The task's own channel setting
  (`ANT_COMMS=none` in every published task) is left as the dataset has it.
- **Agent.** [agent/ant.md](agent/ant.md) is the whole standing prompt: the sandbox, and the three
  tool descriptions from the dataset authors' launcher with example commands. It holds no advice
  about the game. Tools are a shell and file tools.
- **Messages.** The first message is the authors' one-line seat description followed by the task's
  `instruction.md`. Whenever a turn ends, the seat receives the authors' loop prompt, for at most 8
  turns and while the 105-minute loop window is open. A turn is cut off after 30 minutes; the next
  turn continues the same conversation from its last settled tool call.
- **Score.** The world's `result.json`. A separate container without a network replays the saved
  transcript with the dataset's verifier and derives the config the task settings must produce.

## Conditions

The default game is the dataset's own: no signals, and the reference loop. Two options change
the condition, and the manifest and report name them. Compare games only within one condition.

- `--comms text` plays the dataset's text-signal mode: the world setting `ANT_COMMS=text`, and the
  seat prompt [agent/ant_signals.md](agent/ant_signals.md) with the reference description of
  `advertise`. A signal reaches the ants near its sender through `observe`.
- `--watch` adds a decision model beside each seat. Every two minutes the coordinator reads the
  ant's own last 64 seconds of records and asks [agent/progress.md](agent/progress.md) whether
  the load is advancing. After three stalled readings in a row it ends the running turn; the next
  turn continues the same conversation with the loop prompt and one sentence stating how long the
  load has not advanced. It does this at most once in ten minutes, and such turns do not count
  towards the eight. The watch sees only what the ant's own tools return and adds no advice.
- `--reflex` replaces the shell agent with a learning seat, [agent/reflex.mjs](agent/reflex.mjs).
  A decision model chooses every move, about once a second, from the task text, the ant's senses
  and a record of rewards ([agent/move.md](agent/move.md)). The seat scores each move from the
  ant's own observations: one for taking hold of the load after twenty seconds without it, ten times the new ground gained while
  holding it (how much farther from its start the ant came than ever before while holding), and
  a tenth of any other distance the load moved. Every 150 moves the
  seat's model rewrites the ant's lessons ([agent/lessons.md](agent/lessons.md)); a rewrite that
  earns less per move than the bar set by the lessons before it is undone. With signals, an ant advertises one
  line of its lessons. Nothing is learned before the game or carried between games, and the seat
  reads only what `observe` returns to its own ant.
- `--culture` gives every seat the same model and no shell. The model writes rules for the ant's
  reflexes in a small rule language ([agent/revise.md](agent/revise.md)); an interpreter applies
  them to the ant's own senses at every reading ([agent/culture.mjs](agent/culture.mjs)). At
  every reading the interpreter also learns, without a reward, what moving each way does to
  every quantity the ant senses, how wrong its guesses were, and how seldom the ant has been
  where a move took it. The model writes a measure from those quantities, which only weighs the
  outcomes learned; rules can act on the direction worth most, and the measure spreads and is
  undone with the rules. While it holds the load an ant also shows the way it pulls, whether it
  is going that way, and the way of a wall it has met; its neighbours turn those into their own
  axes by the heading they see, count the ways towards their own choice and pass the wall on.
  Every 90 s the seat
  measures the load's travel while the ant held it: how much nearer to or farther from the ant's
  own start the load carried the ant, with its sign, so going back and forth earns nothing. An
  ant shows its rules and their score in its signal, takes over a neighbour's rules when they
  score clearly better, and otherwise joins the larger group around it. When the load gets
  nowhere the model revises the rules, and a revision that earns less than the rules before it
  is undone. An ant begins without rules and with nothing learned, and nothing is carried
  between games. Needs `--comms text`.
- `--game-seconds N` ends the game after N seconds of game time through the dataset's own cap,
  `ANT_STOP_AFTER_S`. A capped game is a shorter trial, not the benchmark's one-hour game.

The replay also measures progress for every game: the share of the way from its start to its goal
that the load covered at its nearest, and the gates it cleared. The world's result remains the
score. Progress only tells apart games that all ended without success.

## Evidence and verdict

Each game writes `results/<id>-<task>/`: `manifest.json` (every pin and setting), `isolation.json`,
`timeline.jsonl` (world clock every 10 s), `filter.json` (relayed, tunnelled and refused requests),
the world's log, result and transcript, each seat's Berry database, logs, files and round summary,
`replay.json`, and `report.md`.

The report marks a game **invalid** when the world saved no finished game or the replay, run id,
ant count or config disagree; such a game has no score. It marks a game **degraded** when the
world readied a seat at the deadline, a seat applied no command, a session ended before the game
did while its loop window was open, or the world clock fell below 0.98 of real time. A degraded
game keeps its score, and the report lists what the harness failed to deliver. Report every game
played, including invalid and degraded ones.

## Differences from the authors' published setup

The authors' launcher configuration (`experiments/antbench/team.yaml` in `huggingface/legion`) is
the reference. These differences remain and belong next to any number quoted from this launcher:

| | Reference | Here |
| --- | --- | --- |
| Harness | Pi | Berry |
| Dataset revision | `7e9c910` | `30470cd`, the first to contain the paper tasks |
| Tool call | `legion-tool world.observe --json '{…}'` from the shell | `/opt/bin/antbench observe '{…}'` from the shell |
| Turn limit | 300 model turns per loop round | 600 runtime calls per loop round |
| Reasoning effort | `medium` | the model catalog's default; the catalog offers no `medium` for some models |
| Seat network | cloud sandbox | no internet; world relay and model tunnel only |
| Seat machine | one cloud sandbox per ant | containers sharing the host CPUs that the world does not use |

The dataset publishes no leaderboard and the conditions of its figure are not published, so a
score from here compares only with other games from this launcher at the same pins.

## Games before the default address was forwarded

Up to commit `1f496c1` a command started by an agent did not receive the world's address, and the
tool's default address did not answer. Agents found the address in the seat process's
environment, 12 to 177 seconds into their session and before the game clock started, and
exported it in their commands from then on. Those games remain what they were played as, with
that handicap. The `--watch` option could not read an ant's records in those versions, so a
game played with it then was a game without a watch.
