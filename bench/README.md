# Benchmarks

Benchmarks compose the root Berry implementation through its public execution
contracts. The protected `berry/bench/` tree is historical reference only.

- [Terminal-Bench 2.1](terminal-bench/README.md): Harbor creates a container per
  trial, Berry runs the ordinary workspace agent there, and Harbor's verifier
  grades the resulting environment.

A machine execution completing is not a benchmark pass. Retain the external
verdict alongside the source snapshot, selected model, accepted calls and errors.
