import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { MemoryStore } from "../../adapters/stores/memory.ts"
import type { Json } from "../../machine/history/canonical.ts"
import { History } from "../../machine/history/history.ts"
import { Runner } from "../../machine/runner/runner.ts"
import type { Clock } from "../../machine/runner/ports.ts"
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
  const { registry, root } = compose({ repo, assembly: "assistant", env: { OPENROUTER_API_KEY: "test-key" }, fetch })
  const history = History.open(new MemoryStore())
  const errors: unknown[] = []
  const runner = Runner.open({ history, components: registry, clock, onError: error => errors.push(error) })
  const session = runner.open(root)
  assert.ok(runner.open(root).equals(session), "the same assembly opens the same conversation")
  const question = textBlock("What is six times seven? Take your time.")
  runner.deliver(session, question.address, "terminal", [question])
  await runner.settled()

  assert.deepEqual(errors, [])
  assert.ok(bodies.every(body => body.model === "deepseek/deepseek-v4-flash"), "every routine runs on the default model")
  const chats = bodies.filter(body => body.messages[0]!.content!.startsWith("You are talking"))
  assert.deepEqual(chats.at(-1)!.messages.slice(1).map(message => message.role), ["user", "assistant", "tool", "assistant", "user"], "the chat answered once the task started, then heard the task end")
  assert.deepEqual(JSON.parse(chats.at(-1)!.messages.at(-1)!.content!).ended, "It is 42.")
  assert.equal(bodies.filter(body => body.messages[0]!.content!.startsWith("Work out")).length, 1)
  assert.ok(!runner.session(session)!.closed)
})

test("an assembly refuses what it cannot bind", () => {
  assert.throws(() => compose({ repo, assembly: "assistant", env: {} }), /needs its key in OPENROUTER_API_KEY/)
  assert.throws(() => compose({ repo, assembly: "absent", env: {} }), /ENOENT/)
})

test("an assembly binds each routine to a model of the class its frontmatter names, or refuses", () => {
  const other = mkdtempSync(join(tmpdir(), "berry-assembly-"))
  try {
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(other, path)), { recursive: true })
      writeFileSync(join(other, path), text)
    }
    put("bundles/judging/bundle.md", "---\nname: judging\ndescription: Judging results.\n---\n")
    put("bundles/judging/routines/judge.md", "---\nname: judge\ndescription: Judge a result.\nmodel: { class: classifier }\n---\nJudge it.\n")
    const assembly = (models: string): void => put("assemblies/x/assembly.yaml", `name: x\nmodels:\n${models}\nbundles: [judging]\nroot: judge\n`)
    const env = { OPENROUTER_API_KEY: "test-key" }
    assembly("  default: { class: generator, provider: openrouter, wire: test/model }")
    assert.throws(() => compose({ repo: other, assembly: "x", env }), /routine judge needs a classifier, which this assembly does not bind/)
    assembly("  default: { class: generator, provider: openrouter, wire: test/model }\n  judge: { class: classifier, provider: openrouter, wire: test/judge }")
    assert.throws(() => compose({ repo: other, assembly: "x", env }), /model judge is a classifier from openrouter, which this client has no adapter for/)
    put("bundles/judging/routines/judge.md", "---\nname: judge\ndescription: Judge a result.\nmodel: { class: classifier, select: { tier: default } }\n---\nJudge it.\n")
    assembly("  default: { class: generator, provider: openrouter, wire: test/model }")
    assert.throws(() => compose({ repo: other, assembly: "x", env }), /routine judge needs a classifier, and model default is a generator/)
    assembly("  default: { class: robot, provider: openrouter, wire: test/model }")
    assert.throws(() => compose({ repo: other, assembly: "x", env }), /model default class is not a model class/)
  } finally {
    rmSync(other, { recursive: true, force: true })
  }
})
