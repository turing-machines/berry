# Benchmarks

Run these commands from the repository root.

| Benchmark | Start here |
| --- | --- |
| [Compositions](compositions/src/run.ts) | `node bench/compositions/src/run.ts --list` lists cases offline. Select a case and repetition count before running a model-backed comparison. |
| [Terminal-Bench](terminal-bench/run.sh) | `bench/terminal-bench/run.sh --prepare-only` prepares the source snapshot. `bench/terminal-bench/run.sh -i constraints-scheduling` runs one Harbor task and its verifier. |
| [AntBench](antbench/README.md) | `bench/antbench/run.sh --dataset <checkout> --model <id>` plays one team game with one session per ant and reports whether its evidence supports the score. |
| [xbench DeepSearch](xbench-deepsearch-2510/) | Dataset and judging support for the research benchmark. |

Terminal-Bench uses Linux x86-64, Docker, Git and uv. Set the provider key for live runs. Compare the grader’s verdict alongside the selected model, source snapshot and trial evidence.
