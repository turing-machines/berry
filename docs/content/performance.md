---
updated: "2026-12-17"
title: Agent session memory and throughput benchmarks
description: Memory per session and throughput for 1000 sessions and 100,000 waiting agents with a simulated model provider.
---

For a separate historical stress test of 1,000 coding sessions with durable storage (using Berry’s earlier Clodex coding agent, since superseded by [Berry Code](https://github.com/turing-machines/berry/tree/main/agents/code)), see [Clodex on one host](https://strawberry.ai/engineering/clodex/#stress-test-attempting-1000-sessions-on-one-host).

These measurements used **in-memory session history** and a simulated model provider. Each session waited for an input, then used two simulated model turns and one Python and one JavaScript helper. Real provider latency, durable write latency and restart recovery are outside these measurements.

| Measurement | Waiting sessions | Inputs in flight | Admission batch | Admission time | Time from inputs to results | Observed result |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Resident memory, Nov 28, 2026 | 100,000 | 100,000 | 64 | 55.11 s | 1,088.48 s | About 42.2 KiB additional RSS per waiting session, sampled before delivery. All 100,000 completed. |
| Single serving process, Nov 29, 2026 | 1,000 | 1,000 | 128 | 0.47 s | 5.40 s | 185.1 completed sessions/s from input delivery to final result. All 1,000 completed. |

The two historical host measurements above used an in-process provider with 8–16 ms delays, Linux on x86-64 (WSL2), 16 available logical CPUs on an Intel Core Ultra 9 275HX, about 47 GiB of RAM and Node.js 26.13.0. Both used 16 dispatches per scheduler turn. The previously published aggregate of 300,000 completions covered four runs. [100,000-session result](/measurements/waiting-sessions.json) · [1,000-session result](/measurements/session-throughput.json)

### Through the public SDK

Through one local runtime URL, eight coordinators reached **193.6 completed sessions/s** in the fastest of five waves of 1,000 in-memory sessions on November 29. The TypeScript SDK delivered all inputs concurrently and received the last streamed outcome after 5.16 s. Including session admission, that wave completed **174.0 sessions/s**. Every wave verified all 1,000 results, both language workers and exactly two model turns per session against a simulated streaming provider. [All five observations](/measurements/sdk-throughput.json)

## Interpreting these results

Each linked receipt identifies the revision and configuration that produced it. The SDK measurement used a multi-process coordinator implementation. The current [local server](/configuration#local-runtime-and-runners) runs a single runtime host. Its [dispatch settings](/configuration#configure-execution-limits-and-automatic-compaction) can differ from these measurements. Use a fresh measurement of the current host, storage and provider before sizing a deployment.
