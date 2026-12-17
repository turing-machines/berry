# AntBench game: antbench-ant-paper-gates

- Result: **no success** after 3600.0 s of game time
- Evidence: **degraded**
- Model: deepseek/deepseek-v4.1-flash-1214 ({"extra_body":{"provider":{"only":["fireworks"],"allow_fallbacks":false,"data_collection":"deny"}}})
- Berry 6cda29a4302a50a58b3805e8d220483db1f4c466, dataset 30470cdcb11dac66aed753525c6741af561082c6, prompt version 3

## What degraded the game

- Seat 3: its session ended 794 s before the game did.

## Notes

- Seats requested routes outside the agent interface: GET / ×5, GET /docs ×3, GET /openapi.json ×6, GET /v1 ×4, GET /v1/status ×2, GET /status ×1, GET /v1/world ×1, GET /v1/episode ×1, GET /v1/run ×2, POST /v1/observe ×5, GET /health ×2, GET /v1/state ×1, GET /v1/debug ×1, GET /v1/ants ×1.

## Seats

| Seat | Commands applied | Readied at deadline | Rounds | Session | Exit |
| --- | --- | --- | --- | --- | --- |
| 0 | 3558 | no | completed, completed, completed, completed, completed, completed, completed, completed | completed | 0 |
| 1 | 354 | no | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 2 | 226 | no | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 3 | 1513 | no | completed, completed, completed, completed, completed, completed, completed, completed | completed (ended early) | 0 |
| 4 | 287 | no | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 5 | 448 | no | completed, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 6 | 2374 | no | completed, completed, completed, completed, completed, completed, completed, completed | completed | 0 |
| 7 | 1439 | no | completed, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 8 | 457 | no | completed, completed, completed, completed, completed, completed, completed, completed | completed | 0 |
| 9 | 435 | no | completed, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
