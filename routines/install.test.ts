import assert from "node:assert/strict"
import { test } from "node:test"
import { MemoryStore } from "../adapters/stores/memory.ts"
import { Address } from "../machine/history/address.ts"
import { Block } from "../machine/history/block.ts"
import { canonicalBytes, parseCanonical, type Json } from "../machine/history/canonical.ts"
import { History } from "../machine/history/history.ts"
import { Budget } from "../machine/control/budget.ts"
import { Control } from "../machine/control/control.ts"
import { Permissions } from "../machine/control/permissions.ts"
import type { Clock, Executor } from "../machine/control/ports.ts"
import { Tool, readText, textBlock } from "../machine/components/tool.ts"
import { Endpoint } from "../machine/components/endpoint.ts"
import { Registry } from "../machine/components/registry.ts"
import { decodeContext, itemBlock, materialize, type Item } from "../machine/compile/context.ts"
import { install } from "./install.ts"
import { parseRoutine } from "./parse.ts"

const json = (value: Json): Block => new Block(canonicalBytes(value), [])
const clock: Clock = { now: () => 0, after: (_, wake) => { const handle = setImmediate(wake); return () => clearImmediate(handle) } }

type Step = Readonly<{ text?: string; calls?: ReadonlyArray<Readonly<{ id: string; name: string; arguments: Json }>> }>
type Seen = Readonly<{ instructions: string; items: Item[]; tools: string[]; read: (address: Address) => Block | undefined }>

/** A generator that answers from a script chosen by what it is shown, and keeps every context it saw. */
const generator = (answer: (seen: Seen) => Step): { executor: Executor; seen: Seen[] } => {
  const seen: Seen[] = []
  const executor: Executor = {
    delivery: "at-least-once",
    effect: "read",
    perform: async invocation => {
      const read = invocation.read
      const context = decodeContext(read(invocation.argument)!)
      const view: Seen = {
        instructions: context.instructions === undefined ? "" : readText(read(context.instructions)!)!,
        items: materialize(read, context.items),
        tools: context.tools.map(tool => Tool.decode(read(tool)!).name),
        read,
      }
      seen.push(view)
      const step = answer(view)
      const args = (step.calls ?? []).map(call => json(call.arguments))
      const item = itemBlock({ kind: "assistant", text: step.text, calls: (step.calls ?? []).map((call, at) => ({ id: call.id, name: call.name, arguments: args[at]!.address })), finishReason: "stop", model: undefined, provider: undefined })
      return { status: "completed", value: item.address, blocks: [...args, item] }
    },
  }
  return { executor, seen }
}

const CHAT = "---\nname: chat\ndescription: Talk with the person.\ntools: [start, research]\n---\nTalk with the person. Start research for questions that need it.\n"
const RESEARCH = "---\nname: research\ndescription: Research a question.\n---\nResearch the question and answer it.\n"

test("installation resolves every listed name to exactly one component, and refuses the rest", () => {
  const registry = new Registry()
  const model = new Endpoint({ class: "generator", provider: "test", wire: "test/model" })
  const lookup = new Tool({ name: "lookup", description: "Look something up." })
  assert.throws(() => install(registry, { routines: [parseRoutine(CHAT)], tools: [], model: () => model.address }), /lists research, which names nothing/)
  assert.throws(() => install(new Registry(), { routines: [parseRoutine(RESEARCH)], tools: [new Tool({ name: "research", description: "A tool." })], model: () => model.address }), /two components are named research/)
  assert.throws(() => install(new Registry(), { routines: [parseRoutine("---\nname: start\ndescription: x\n---\n")], tools: [], model: () => model.address }), /name of a built-in/)
  assert.throws(() => install(new Registry(), { routines: [parseRoutine("---\nname: a\ndescription: x\ntools: [start, lookup]\n---\n")], tools: [lookup], model: () => model.address }), /lists start, but none of its tools is a routine/)
  const owners = install(new Registry(), { routines: [parseRoutine(CHAT), parseRoutine(RESEARCH)], tools: [], model: () => model.address })
  assert.deepEqual([...owners.keys()], ["chat", "research"])
})

test("a chat starts research as a separate task, keeps talking, and hears the task's answer as a message", async () => {
  const { executor, seen } = generator(view => {
    const last = view.items.at(-1)!
    if (view.instructions.startsWith("Research")) return { text: "Paris is the capital of France." }
    if (last.kind === "user" && last.source === undefined) return { calls: [{ id: "s1", name: "start", arguments: { routine: "research", argument: "What is the capital of France?" } }] }
    if (last.kind === "tool_result") return { text: "I started the research; I will tell you when it answers." }
    return { text: "The research answered: Paris." }
  })
  const registry = new Registry()
  const model = new Endpoint({ class: "generator", provider: "test", wire: "test/model" })
  registry.addModel(model, executor)
  const routines = [parseRoutine(CHAT, "chat.md"), parseRoutine(RESEARCH, "research.md")]
  const owners = install(registry, { routines, tools: [], model: () => model.address })
  const history = History.open(new MemoryStore())
  const errors: unknown[] = []
  const control = Control.open({ history, components: registry, clock, onError: error => errors.push(error) })
  const hello = textBlock("What is the capital of France?")
  const chat = routines[0]!.tool.address
  const session = control.open({ owner: chat, argument: hello.address, permissions: new Permissions(owners.get("chat")!.wants), budget: new Budget({}), blocks: [...registry.blocks(), hello] })
  await control.settled()

  assert.deepEqual(errors, [])
  const chats = seen.filter(view => view.instructions.startsWith("Talk"))
  assert.deepEqual(chats[0]!.tools, ["research", "start"], "start is offered only because the routine lists it")
  const receipt = chats[1]!.items.at(-1)!
  assert.ok(receipt.kind === "tool_result")
  const started = (parseCanonical(chats[1]!.read(receipt.content!)!.data()) as { started: string }).started
  const research = seen.find(view => view.instructions.startsWith("Research"))!
  assert.deepEqual(research.items.map(item => item.kind === "user" ? readText(research.read(item.content)!) : item.kind), ["What is the capital of France?"])
  const ending = chats[2]!.items.at(-1)!
  assert.ok(ending.kind === "user" && ending.source === `session:${started}`, "the task's answer arrives from the task's own session")
  assert.equal(readText(chats[2]!.read(ending.content)!), "Paris is the capital of France.")
  assert.ok(!control.session(session)!.closed, "the chat keeps talking")
  assert.ok(control.session(Address.parse(started))!.closed, "the task ended when it answered")
})

