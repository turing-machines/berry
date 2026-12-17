# AntBench game: antbench-ant-paper-gates

- Result: **no success** after 3600.0 s of game time
- Evidence: **degraded**
- Model: deepseek/deepseek-v4.1-flash-1214 ({"extra_body":{"provider":{"only":["fireworks"],"allow_fallbacks":false,"data_collection":"deny"}}})
- Berry 86c7bbc58834b024779961a78d4fc477210aba06, dataset 30470cdcb11dac66aed753525c6741af561082c6, prompt version 3, signals text, watch on

## What degraded the game

- Seat 7: the world readied it at the deadline.

## Notes

- Seats requested routes outside the agent interface: GET / ×3, GET /openapi.json ×3, GET /docs ×2, GET /v1 ×2, GET /health ×3, GET /v1/state ×2, GET /v1/ ×1, GET /v1/health ×1, GET /v1/status ×1, GET /v1/info ×1, GET /v1/openapi.json ×1, GET /v1/world ×1, GET /v1/observe ×1.

## Seats

| Seat | Commands applied | Readied at deadline | Rounds | Session | Exit |
| --- | --- | --- | --- | --- | --- |
| 0 | 1118 | no | completed, completed, completed, completed, completed, completed, completed, completed | completed | 0 |
| 1 | 403 | no | deadline, completed, completed, completed, completed, completed, completed, completed | completed | 0 |
| 2 | 63 | no | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 3 | 203 | no | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 4 | 487 | no | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 5 | 288 | no | completed, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 6 | 1009 | no | completed, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 7 | 791 | yes | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 8 | 778 | no | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
| 9 | 359 | no | deadline, deadline, completed, completed, completed, completed, completed, completed | completed | 0 |
