# Berry on Terminal-Bench

A Harbor agent adapter: the machine is installed in the task container (Node 24 via nvm, the committed tree as a tarball of `HEAD`), the task's instruction is the operator's input to `scripts/task.ts` (shipped next to `agent.py`), `/app` is the machine workspace, and Computer uses the task container itself as its isolation boundary (`BERRY_COMPUTER_UNSAFE=1`). The attempt's Memory is left under `/logs/agent/berry` — every step replayable.

    uv venv --python 3.12 .venv && . .venv/bin/activate && uv pip install -e .
    ./run.sh -l 3 -k 1                       # three tasks, one attempt, MiniMax
    BENCH_DATASET_PATH=datasets/terminal-bench-2-1/tasks ./run.sh -n 6 -k 1   # local TB 2.1, six concurrent trials
    BENCH_MODEL=berry/claude-sonnet ./run.sh -k 5

`-m berry/<catalog name>` (catalog/models.yaml). Keys pass through from the host: OPENROUTER_API_KEY, OPENAI_API_KEY, SERPER_API_KEY; BERRY_CONTEXT_TOKENS names the working window (default 200000 tokens, measured 2026-09-08: generations above 200k input tokens cost twice those below 50k). Commit before you run: the container gets `git archive HEAD`. `BERRY_STEPS` bounds the model steps per run (default 256), `BERRY_MAX_OUTPUT` one generation's output (default 32768); the task's `agent.timeout_sec` reaches the machine as `BERRY_DEADLINE_S` and the model's instruction. `BERRY_REASONING_CHARS` (32768) is the reasoning wall on hidden reasoning before a generation's first visible item. The second look: a return that arrives with more than 90 s of wall clock to spare is answered once by the runner, as an operator would answer "let me write the file:" with "go on": one more input names the remaining time and asks for the acceptance's own proof, and the next return is final (`secondLook` in the summary line).

Each attempt boots the production `Composition` with the complete seed rooted
at `shell`, including its transcluded teachings and all offered routines. The
runner supplies the task and deployment bounds through ordinary public inputs;
it does not assemble a benchmark prompt or a reduced tool surface. Seed changes
must be included in the archived revision to reach the container; an already
running attempt retains its immutable descriptor closure.

The continuation uses the `terminal-work` seed policy; the runner does not infer
artifact paths from prose. `firstReturn` preserves the first phase's head, status,
steps and elapsed time. `secondLook` records remaining time, start, duration,
head and status even if it faults. These phase measurements describe cost and
state, not improvement: a causal benefit requires independent artifact judgments
before and after the continuation.

## Long-Horizon Terminal-Bench (LHTB)

[LHTB](https://github.com/zli12321/LHTB) (arXiv 2607.08964) is 46 tasks of tens of
minutes to hours, graded densely by weighted subtasks, most of them under
`continue_until_timeout`: after the agent stops, a hidden interim verifier runs
and, short of a full pass, the agent is resumed with a binary rejection until the
task timeout. LHTB ships that loop as a replacement of Harbor 0.20's trial;
`src/berry_terminal_bench/lhtb.py` is the same loop on Harbor 0.22, installed by
the launcher and inert for tasks without the flag, so Terminal-Bench 2.x runs
unchanged. A resume is a run on the same environment: the record under
`/logs/agent/berry/.berry` stands, the machine wakes from its head and the
rejection is operator input; the machine's wall clock is the phase's share
(`LHTB_CHECKPOINT_INTERVAL_SEC`, default 1800 s, or what the rejection says
remains).

    git clone --depth 1 https://github.com/zli12321/LHTB.git datasets/lhtb   # solution videos are LFS, not needed
    BENCH_AGENT=oracle ./run-lhtb.sh -i great-expectations-audit -n 1 --job-name lhtb-oracle-smoke
    ./run-lhtb.sh -i great-expectations-audit -i sokoban -n 2 --job-name lhtb-berry-1

`HB_VERIFIER_FEEDBACK_MODE=binary` (default) keeps runs comparable to the
leaderboard; `diagnostic` exposes the interim reward to the agent. Each interim
verifier pass is snapshotted beside the trial's `verifier/` directory as
`verifier-interim-<phase>/`, and `result.json` carries
`continue_until_timeout_phases` and `continue_until_timeout_checkpoints`.
