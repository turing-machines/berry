---
title: Calls
description: Follow one invocation of a routine or tool from its input to its outcome.
---

A **call** is one invocation of a routine or tool. Invoking a transcription routine once for each of two audio files produces two calls. Each has its own ID, input and outcome, so the caller can match each transcript to its source even if the calls finish out of order. [Routines](/routines)

Each [thread](/threads) starts with a root call. A routine can start several children in the same thread. A binding is the name the caller uses to reach a routine or tool with an input and output contract. The runtime checks the binding, input, permissions and budget before accepting a child. A rejected proposal has no call ID to wait on.

## Start two calls and collect their results

Create these two files in an empty directory.

```json title="berry.json"
{
  "name": "example.review",
  "main": "MAIN.mjs#main",
  "entries": {
    "review": "MAIN.mjs#review"
  }
}
```

Save the JavaScript module beside `berry.json`. Both calls start before the parent waits for their results. The example uses no model.

```js title="MAIN.mjs"
export async function main(text, ctx) {
  const words = await ctx.call("review", {text, check: "words"})
  const lines = await ctx.call("review", {text, check: "lines"})
  const results = await Promise.all([words.wait(), lines.wait()])
  return results.map(result => {
    if (result.status !== "completed") throw new Error(JSON.stringify(result))
    return result.value
  })
}

export function review({text, check}) {
  const count = check === "words" ? (text.match(/\S+/g) ?? []).length : text.split("\n").length
  return {check, count}
}
```

Run `berry run . --input "Hello Ada"`. Expect two words and one line. The two calls share the `review` definition. Each handle identifies one invocation, so the results stay in the requested order even if the second call finishes first.

## Read an outcome

In JavaScript, `await ctx.call(name, input)` returns a handle on acceptance. Use `await child.read()` to receive a [port message](/ports) and `await child.wait()` for the final outcome. In Python, `ctx.start_call(name, data)` returns a handle and `ctx.call(name, data)` waits for the outcome directly.

| Outcome status | Meaning |
| --- | --- |
| `completed` | `value` carries the return value. Check any application-level result such as a process exit code. |
| `failed` | Inspect `value` for the reported failure. |
| `cancelled` | Cancellation ended the call. |
| `deadline` | The call reached its deadline. |
| `unknown` | The effect may already have occurred. [Reconcile the original receipt](/recovery) before retrying. |

With the [native call tools](/tools#routine-calls), use `call_read` to check status, read output or wait. Use `call_send` for a follow-up message and `call_cancel` to request cancellation. Stopping observation leaves the call running.

## Limit a child call

Pass access as the third argument, for example `await ctx.call("review", input, {calls: 8, timeout: 5000})`. A relative `timeout` starts at admission and is measured in milliseconds. An absolute `deadline` uses Unix milliseconds. The parent’s deadline still applies.

- Use `permissions` to restrict the child’s bindings or `deny` to remove particular permissions. The child cannot grant itself access the parent lacks.
- Use `state: {scope: "review", readOnly: true}` to let the child read a narrower [state namespace](/tools#session-state). A descendant can narrow it again.
- Use `caller: true` to delegate access to the caller’s [context](/tools#call-context). This is separate from sharing a value by reference.
- For a generation routine, `config` supplies model settings and `fork` selects an owned generation snapshot. For example, `fork: {call: previous.id}` uses an earlier call from the caller’s subtree. Set `turns` to select a prefix that ends with all its tool calls settled. Set `mode: "portable"` to carry the exchange to a different configuration.
