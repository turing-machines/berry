# Berry on Terminal-Bench

A Harbor agent adapter: the machine is installed in the task container (Node via nvm, the repo at `BERRY_REF`), the task's instruction is its startup argument, and Computer uses the task container itself as its isolation boundary (`BERRY_COMPUTER_UNSAFE=1`). The harness synchronizes `/app` into the machine's `.berry/workspace` before the run and synchronizes the result back afterwards. The attempt's Memory is left under `/logs/agent/berry` — every step replayable.

    uv venv --python 3.12 .venv && . .venv/bin/activate && uv pip install -e .
    ./run.sh -l 3 -k 1                       # three tasks, one attempt, MiniMax
    BENCH_MODEL=berry/claude-sonnet ./run.sh -k 5

`-m berry/<catalog name>` (catalog/models.yaml). Keys pass through from the host: OPENROUTER_API_KEY, OPENAI_API_KEY, SERPER_API_KEY. `BERRY_REF` pins the commit installed in the container (default `main`), `BERRY_BUDGET` the steps per run (default 200).
