# Benchmarks

Run these commands from the repository root.

| Benchmark | Start here |
| --- | --- |
| [Compositions](compositions/src/run.ts) | `node bench/compositions/src/run.ts --list` lists cases offline. Select a case and repetition count before running a model-backed comparison. |
| [Compound AI](compound-ai/README.md) | `berry run bench/compound-ai/agent` runs the 3-model classifier + cascade package on a built-in multi-hop example. `node bench/compound-ai/run.ts --list` inspects the 150-item paired benchmark studies (`cascade`, `filter`). |
| [SWE-bench Pro](swe-bench-pro/run.sh) | `bench/swe-bench-pro/run.sh --list` lists tasks from the pinned V2 split. Runs [Berry Code](../agents/code/) inside an isolated workspace and grades only the resulting patch against a clean image. Supports `--limit`, `--offset`, `--model` and `--regrade`. |
| [Terminal-Bench](terminal-bench/run.sh) | `bench/terminal-bench/run.sh --prepare-only` prepares the source snapshot. `bench/terminal-bench/run.sh -i constraints-scheduling` runs one Harbor task and its verifier. |
| [xbench DeepSearch](xbench-deepsearch-2510/) | Dataset and judging support for the research benchmark. |

SWE-bench Pro and Terminal-Bench use Linux x86-64, Docker, Git and uv; SWE-bench Pro also requires bubblewrap (`bwrap`). Set the provider key for live runs. Compare the grader’s verdict alongside the selected model, source snapshot and trial evidence.
