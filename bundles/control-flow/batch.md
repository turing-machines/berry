---
name: filter_requests
description: Fan out independent switch compositions, join their results, and skip unrelated requests.
model: {provider: openrouter, id: deepseek/deepseek-v4.1-flash, max_output_tokens: 4096, effort: low}
input: {type: array, items: {type: string}}
output: {type: object}
tools: [route_request]
---
For each message in the input array, call route_request with that exact string.
Issue all independent route_request calls together in a single parallel tool-call batch.
Wait for every actual child result. Then walk results in original input order.
For branch other, skip the answer and append its original index to skipped (continue).
For every other branch, append {index, branch, answer} to answers, copying the exact child result.
Return only {answers, skipped}. Never route or answer messages yourself and never execute code.
An admission receipt is not a completed child result.
