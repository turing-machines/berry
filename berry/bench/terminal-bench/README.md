# Berry on Terminal-Bench

A Harbor agent adapter: the machine is installed in the task container (Node 24 via nvm, the committed tree as a tarball of `HEAD`), the task's instruction is the operator's input to `scripts/task.ts` (shipped next to `agent.py`), `/app` is the machine workspace, and Computer uses the task container itself as its isolation boundary (`BERRY_COMPUTER_UNSAFE=1`). The attempt's Memory is left under `/logs/agent/berry` — every step replayable.

    uv venv --python 3.12 .venv && . .venv/bin/activate && uv pip install -e .
    ./run.sh -l 3 -k 1                       # three tasks, one attempt, MiniMax
    BENCH_DATASET_PATH=datasets/terminal-bench-2-1/tasks ./run.sh -n 6 -k 1   # local TB 2.1, six concurrent trials
    BENCH_MODEL=berry/claude-sonnet ./run.sh -k 5

`-m berry/<catalog name>` (catalog/models.yaml). Keys pass through from the host: OPENROUTER_API_KEY, OPENAI_API_KEY, SERPER_API_KEY. Commit before you run: the container gets `git archive HEAD`. `BERRY_STEPS` bounds the model steps per run (default 256), `BERRY_MAX_OUTPUT` one generation's output (default 32768); the task's `agent.timeout_sec` reaches the machine as `BERRY_DEADLINE_S` and the model's instruction. `BERRY_REASONING_CHARS` (65536) is the reasoning wall on hidden reasoning before a generation's first visible item. THE SECOND LOOK: a return that arrives with more than 90 s of wall clock to spare is answered once by the runner, as an operator would answer "let me write the file:" with "go on": one more input names the remaining time and asks for the acceptance's own proof, and the next return is final (`secondLook` in the summary line).
