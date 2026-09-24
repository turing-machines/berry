import assert from "node:assert/strict"
import { test } from "node:test"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { MemoryStore } from "../../adapters/stores/memory.ts"
import type { Json } from "../../machine/history/canonical.ts"
import { History } from "../../machine/history/history.ts"
import { Control } from "../../machine/control/control.ts"
import type { Clock } from "../../machine/control/ports.ts"
import { textBlock } from "../../machine/components/tool.ts"
import { compose } from "./compose.ts"

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const clock: Clock = { now: () => 0, after: (_, wake) => { const handle = setImmediate(wake); return () => clearImmediate(handle) } }

/** A router that answers each routine by its instructions, and keeps what it was sent. */
const router = (answer: (system: string, messages: ReadonlyArray<{ role: string; content: string | null }>) => Json) => {
  const bodies: Array<{ messages: Array<{ role: string; content: string | null }>; model: string }> = []
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body)) as { messages: Array<{ role: string; content: string | null }>; model: string }
    bodies.push(body)
    const message = answer(body.messages[0]!.content ?? "", body.messages)
    return new Response(JSON.stringify({ model: body.model, choices: [{ message: { role: "assistant", content: null, ...message as object }, finish_reason: "stop" }] }), { status: 200 })
  }) as typeof globalThis.fetch
  return { fetch, bodies }
}

test("the assistant assembles from its declarations and talks, handing a longer question to research", async () => {
  const { fetch, bodies } = router((system, messages) => {
    if (system.startsWith("Work out")) return { content: "It is 42." }
    const last = messages.at(-1)!
    if (last.role === "user" && last.content === "What is six times seven? Take your time.") {
      return { tool_calls: [{ id: "s1", type: "function", function: { name: "start", arguments: JSON.stringify({ routine: "research", argument: "What is six times seven?" }) } }] }
    }
    if (last.role === "tool") return { content: "I started research on it." }
    return { content: `Research says: ${JSON.parse(last.content!).ended}` }
  })
  const { registry, root } = compose({ repo, agent: "assistant", env: { OPENROUTER_API_KEY: "test-key" }, fetch })
  const history = History.open(new MemoryStore())
  const errors: unknown[] = []
  const control = Control.open({ history, components: registry, clock, onError: error => errors.push(error) })
  const session = control.open(root)
  assert.ok(control.open(root).equals(session), "the same assembly opens the same conversation")
  const question = textBlock("What is six times seven? Take your time.")
  control.deliver(session, question.address, "terminal", [question])
  await control.settled()

  assert.deepEqual(errors, [])
  assert.ok(bodies.every(body => body.model === "deepseek/deepseek-v4-flash"), "every routine runs on the default model")
  const chats = bodies.filter(body => body.messages[0]!.content!.startsWith("You are talking"))
  assert.deepEqual(chats.at(-1)!.messages.slice(1).map(message => message.role), ["user", "assistant", "tool", "assistant", "user"], "the chat answered once the task started, then heard the task end")
  assert.deepEqual(JSON.parse(chats.at(-1)!.messages.at(-1)!.content!).ended, "It is 42.")
  assert.equal(bodies.filter(body => body.messages[0]!.content!.startsWith("Work out")).length, 1)
  assert.ok(!control.session(session)!.closed)
})

test("an assembly refuses what it cannot bind", () => {
  assert.throws(() => compose({ repo, agent: "assistant", env: {} }), /needs its key in OPENROUTER_API_KEY/)
  assert.throws(() => compose({ repo, agent: "absent", env: {} }), /ENOENT/)
})
