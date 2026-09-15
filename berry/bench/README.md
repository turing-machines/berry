# External benchmarks

Both runners execute the production Berry Composition and full shell seed.
Task success comes from the benchmark's external verifier; a model return is
not a passing score. Commit the implementation before running: jobs pin a Git
subtree and use the runner and seed from that revision.

| Benchmark | Launcher | Evaluation |
| --- | --- | --- |
| [Terminal-Bench / LHTB](terminal-bench/README.md) | `bash bench/terminal-bench/run.sh` | Harbor task verifiers |
| [WebArena-Verified](webarena-verified/README.md) | `bash bench/webarena-verified/run.sh` | Official response and network-trace evaluators |
