# Berry on Terminal-Bench

A Harbor agent adapter: the machine is installed in the task container (node via nvm, the repo at `BERRY_REF`, the seed folded into an image), the task's instruction is its input, the shell device is composed (`BERRY_SHELL=1` — the container is the sandbox), and the tape of the attempt is left under `/logs/agent/berry` — every step replayable.

    uv venv --python 3.12 .venv && . .venv/bin/activate && uv pip install -e .
    ./run.sh -l 3 -k 1                       # three tasks, one attempt, MiniMax
    BENCH_MODEL=berry/claude-sonnet ./run.sh -k 5

`-m berry/<catalog name>` (catalog/models.yaml). Keys pass through from the host: OPENROUTER_API_KEY, OPENAI_API_KEY, SERPER_API_KEY. `BERRY_REF` pins the commit installed in the container (default `main`), `BERRY_BUDGET` the steps per run (default 200).
