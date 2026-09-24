import assert from "node:assert/strict"
import { test } from "node:test"
import { MemoryStore } from "../adapters/stores/memory.ts"
import { Address } from "../machine/history/address.ts"
import { Block } from "../machine/history/block.ts"
import { canonicalBytes, canonicalOrUndefined, parseCanonical, type Json } from "../machine/history/canonical.ts"
import { History } from "../machine/history/history.ts"
import { Budget } from "../machine/runner/budget.ts"
import { Runner } from "../machine/runner/runner.ts"
import { Permissions } from "../machine/runner/permissions.ts"
import type { Clock, Handler, Policy } from "../machine/runner/ports.ts"
import type { Outcome } from "../machine/runner/outcome.ts"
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
const generatorFor = (answer: (seen: Seen) => Step): { handler: Handler; seen: Seen[] } => {
  const seen: Seen[] = []
  const handler: Handler = {
    readOnly: true,
    destructive: false,
    idempotent: true,
    handle: async call => {
      const read = call.read
      const context = decodeContext(read(call.argument)!)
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
  return { handler, seen }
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
  const policies = install(new Registry(), { routines: [parseRoutine(CHAT), parseRoutine(RESEARCH)], tools: [], model: () => model.address })
  assert.deepEqual([...policies.keys()], ["chat", "research"])
})

test("a chat starts research as a separate task, keeps talking, and hears the task's answer as a message", async () => {
  const { handler, seen } = generatorFor(view => {
    const last = view.items.at(-1)!
    if (view.instructions.startsWith("Research")) return { text: "Paris is the capital of France." }
    if (last.kind === "user" && last.source === undefined) return { calls: [{ id: "s1", name: "start", arguments: { routine: "research", argument: "What is the capital of France?" } }] }
    if (last.kind === "tool_result") return { text: "I started the research; I will tell you when it answers." }
    return { text: "The research answered: Paris." }
  })
  const registry = new Registry()
  const model = new Endpoint({ class: "generator", provider: "test", wire: "test/model" })
  registry.addModel(model, handler)
  const routines = [parseRoutine(CHAT, "chat.md"), parseRoutine(RESEARCH, "research.md")]
  const policies = install(registry, { routines, tools: [], model: () => model.address })
  const history = History.open(new MemoryStore())
  const errors: unknown[] = []
  const runner = Runner.open({ history, components: registry, clock, onError: error => errors.push(error) })
  const hello = textBlock("What is the capital of France?")
  const chat = routines[0]!.tool.address
  const session = runner.open({ policy: chat, argument: hello.address, permissions: new Permissions(policies.get("chat")!.wants), budget: new Budget({}), blocks: [...registry.blocks(), hello] })
  await runner.settled()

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
  assert.ok(!runner.session(session)!.closed, "the chat keeps talking")
  assert.ok(runner.session(Address.parse(started))!.closed, "the task ended when it answered")
})


test("a routine runs on the model class its frontmatter names: a classifier answers once, and its decision is the return", async () => {
  const COMPLETION = [
    "---",
    "name: completion",
    "description: Judge whether a result reaches its goal.",
    "input_schema: { type: object, required: [goal, result], properties: { goal: { type: string }, result: { type: string } } }",
    "output_schema:",
    "  type: object",
    "  required: [reached]",
    "  properties:",
    "    reached: { type: number, minimum: 0, maximum: 1, description: The result reaches the goal. }",
    "model: { class: classifier }",
    "---",
    "Judge the result only against the goal as written.",
  ].join("\n")
  const shown: Array<{ instructions: string; question: Json; schema: Json | undefined }> = []
  let decision: Json = { reached: 0.92 }
  const classifier: Handler = {
    readOnly: true,
    destructive: false,
    idempotent: true,
    handle: async call => {
      const context = decodeContext(call.read(call.argument)!)
      const [question] = materialize(call.read, context.items)
      shown.push({ instructions: readText(call.read(context.instructions!)!)!, question: question!.kind === "user" ? parseCanonical(call.read(question!.content)!.data()) : null, schema: context.outputSchema })
      const answer = json(decision)
      return { status: "completed", value: answer.address, blocks: [answer] }
    },
  }
  const model = new Endpoint({ class: "classifier", provider: "test", wire: "test/judge" })
  const routine = parseRoutine(COMPLETION, "completion.md")

  const ask = async (): Promise<Readonly<{ outcome: Outcome | undefined; history: History }>> => {
    let outcome: Outcome | undefined
    const argument = json({ goal: "Name the capital of France.", result: "Paris." })
    const caller: Policy = {
      ready: () => true,
      step: input => {
        if (input.last === undefined) return { blocks: [argument], outgoing: [{ call: routine.tool.address, argument: argument.address }] }
        const arrived = input.inbox.find(arrival => arrival.kind === "result")
        if (arrived?.kind === "result") outcome = arrived.outcome
        return {}
      },
    }
    const self = new Tool({ name: "caller", description: "Calls the judge." })
    const registry = new Registry()
    registry.addModel(model, classifier)
    install(registry, { routines: [routine], tools: [], model: () => model.address })
    registry.add(self, { policy: caller, wants: [] })
    const history = History.open(new MemoryStore())
    const runner = Runner.open({ history, components: registry, clock, onError: () => {} })
    const seed = textBlock("")
    runner.open({ policy: self.address, argument: seed.address, permissions: new Permissions([routine.tool.address, model.address]), budget: new Budget({}), blocks: [...registry.blocks(), seed] })
    await runner.settled()
    return { outcome, history }
  }

  const first = await ask()
  assert.equal(first.outcome?.status, "completed")
  assert.deepEqual(parseCanonical(first.history.get(first.outcome!.value!)!.data()), { reached: 0.92 }, "the classifier's decision is the routine's return")
  assert.equal(shown.length, 1, "a classifier is asked once")
  assert.equal(shown[0]!.instructions, "Judge the result only against the goal as written.")
  assert.deepEqual(shown[0]!.question, { goal: "Name the capital of France.", result: "Paris." })
  assert.deepEqual((shown[0]!.schema as { required: Json }).required, ["reached"], "the questions travel as the output_schema")

  decision = { reached: 3 }
  const second = await ask()
  assert.equal(second.outcome?.status, "failed")
  assert.match(String((parseCanonical(second.history.get(second.outcome!.value!)!.data()) as { runner: Json }).runner), /the classifier answered outside the routine's output_schema: \/reached: greater than 1/)
})

/** Calls one target once from a code policy at the root, allowed everything the registry holds, and keeps how the
 * call ended. */
const callOnce = async (registry: Registry, target: Address, argument: Block, budget = new Budget({ calls: 40 })): Promise<Readonly<{ outcome: Outcome | undefined; history: History }>> => {
  let outcome: Outcome | undefined
  const caller: Policy = {
    ready: () => true,
    step: input => {
      if (input.last === undefined) return { blocks: [argument], outgoing: [{ call: target, argument: argument.address }] }
      const arrived = input.inbox.find(arrival => arrival.kind === "result")
      if (arrived?.kind === "result") outcome = arrived.outcome
      return {}
    },
  }
  const self = new Tool({ name: "caller", description: "Calls one target once." })
  registry.add(self, { policy: caller, wants: [] })
  const history = History.open(new MemoryStore())
  const runner = Runner.open({ history, components: registry, clock, onError: () => {} })
  const seed = textBlock("")
  runner.open({ policy: self.address, argument: seed.address, permissions: new Permissions(registry.blocks().map(block => block.address)), budget, blocks: [...registry.blocks(), seed] })
  await runner.settled()
  return { outcome, history }
}

const decide = (value: Json): Promise<Readonly<{ status: "completed"; value: Address; blocks: Block[] }>> => {
  const decision = json(value)
  return Promise.resolve({ status: "completed", value: decision.address, blocks: [decision] })
}

/** A machine whose research routine is kept from stopping by one Stop hook, whichever body the hook has: code, a
 * routine with a prompt, or code that asks a classifier routine. */
const hooked = (hook: "cite_check" | "reviewer" | "judged", citeCheck?: Handler) => {
  const generatorModel = new Endpoint({ class: "generator", provider: "test", wire: "test/model" })
  const classifierModel = new Endpoint({ class: "classifier", provider: "test", wire: "test/judge" })
  const hookEvent = (item: Item, read: (address: Address) => Block | undefined): { [key: string]: Json } | undefined => {
    const value = item.kind === "user" ? canonicalOrUndefined(read(item.content)!.data()) : undefined
    return typeof value === "object" && value !== null && !Array.isArray(value) && "hook_event_name" in value ? value : undefined
  }
  const { handler: generator, seen } = generatorFor(view => {
    if (view.instructions.startsWith("Review")) {
      const event = JSON.parse(readText(view.read((view.items[0] as { content: Address }).content)!)!) as { last_assistant_message: string }
      return { text: JSON.stringify(event.last_assistant_message.includes("per ") ? {} : { decision: "block", reason: "Cite a source." }) }
    }
    return { text: view.items.some(item => hookEvent(item, view.read) !== undefined) ? "Paris, per Britannica." : "Paris." }
  })
  const classifier: Handler = {
    readOnly: true, destructive: false, idempotent: true,
    handle: call => {
      const context = decodeContext(call.read(call.argument)!)
      const question = materialize(call.read, context.items)[0] as { content: Address }
      const { result } = parseCanonical(call.read(question.content)!.data()) as { result: string }
      return decide({ reached: result.includes("per ") ? 0.95 : 0.2 })
    },
  }
  const routines = [
    parseRoutine(`---\nname: research\ndescription: Research a question.\nhooks: { Stop: [${hook}] }\n---\nAnswer the question.\n`, "research.md"),
    parseRoutine("---\nname: reviewer\ndescription: Review an answer against its goal.\noutput_schema: { type: object, properties: { decision: { enum: [block] }, reason: { type: string } }, additionalProperties: false }\n---\nReview the answer against the goal. Block it when a source is missing.\n", "reviewer.md"),
    parseRoutine("---\nname: completion\ndescription: Judge whether a result reaches its goal.\ninput_schema: { type: object, required: [goal, result], properties: { goal: { type: string }, result: { type: string } } }\noutput_schema: { type: object, required: [reached], properties: { reached: { type: number, minimum: 0, maximum: 1 } } }\nmodel: { class: classifier }\n---\nJudge the result only against the goal.\n", "completion.md"),
  ]
  const completion = routines[2]!
  const registry = new Registry()
  registry.addModel(generatorModel, generator)
  registry.addModel(classifierModel, classifier)
  const cite = new Tool({ name: "cite_check", description: "Check that the answer cites a source." })
  registry.add(cite, {
    handler: citeCheck ?? {
      readOnly: true, destructive: false, idempotent: true,
      handle: call => {
        const event = parseCanonical(call.read(call.argument)!.data()) as { last_assistant_message: string }
        return decide(event.last_assistant_message.includes("per ") ? {} : { decision: "block", reason: "Cite a source." })
      },
    },
  })
  // Code that composes a classifier: it asks the completion routine, then turns the probability into a decision.
  const judgedOwner: Policy = {
    ready: () => true,
    step: input => {
      if (input.last === undefined) {
        const event = parseCanonical(input.read(input.argument)!.data()) as { goal: string; last_assistant_message: string }
        const question = json({ goal: event.goal, result: event.last_assistant_message })
        return { blocks: [question], outgoing: [{ call: completion.tool.address, argument: question.address }] }
      }
      const arrived = input.inbox.find(arrival => arrival.kind === "result")
      const reached = arrived?.kind === "result" && arrived.outcome.status === "completed" ? (parseCanonical(input.read(arrived.outcome.value!)!.data()) as { reached: number }).reached : 0
      const decision = json(reached >= 0.7 ? {} : { decision: "block", reason: `The result reaches its goal with probability ${reached}; cite a source.` })
      return { blocks: [decision], return: decision.address }
    },
  }
  const judged = new Tool({ name: "judged", description: "Judge the answer with a classifier." })
  registry.add(judged, { policy: judgedOwner, wants: [completion.tool.address, classifierModel.address] })
  install(registry, { routines, tools: [cite, judged], model: routine => routine.model.class === "classifier" ? classifierModel.address : generatorModel.address })
  return { registry, research: routines[0]!, researched: () => seen.filter(view => view.instructions === "Answer the question.") }
}

test("a Stop hook can be anything — code, a routine with a prompt, or code that asks a classifier — and its block keeps the routine working in the same session", async () => {
  for (const hook of ["cite_check", "reviewer", "judged"] as const) {
    const machine = hooked(hook)
    const { outcome, history } = await callOnce(machine.registry, machine.research.tool.address, textBlock("What is the capital of France?"))
    assert.equal(outcome?.status, "completed", hook)
    assert.equal(readText(history.get(outcome!.value!)!), "Paris, per Britannica.", `${hook}: the answer the hook let through is the return`)
    const asked = machine.researched()
    assert.equal(asked.length, 2, `${hook}: one block, so the model is asked twice in the same session`)
    const reason = asked[1]!.items.at(-1)!
    assert.ok(reason.kind === "user", hook)
    const feedback = parseCanonical(asked[1]!.read(reason.content)!.data()) as { hook_event_name: string; hook: string; reason: string }
    assert.equal(feedback.hook_event_name, "Stop", hook)
    assert.equal(feedback.hook, hook)
    assert.match(feedback.reason, /cite a source/i, hook)
  }
})

test("a Stop hook learns whether the routine is already working on because of it, and its own failure never blocks", async () => {
  const events: boolean[] = []
  const counting: Handler = {
    readOnly: true, destructive: false, idempotent: true,
    handle: call => {
      const event = parseCanonical(call.read(call.argument)!.data()) as { last_assistant_message: string; stop_hook_active: boolean }
      events.push(event.stop_hook_active)
      return decide(event.last_assistant_message.includes("per ") ? {} : { decision: "block", reason: "Cite a source." })
    },
  }
  const machine = hooked("cite_check", counting)
  await callOnce(machine.registry, machine.research.tool.address, textBlock("What is the capital of France?"))
  assert.deepEqual(events, [false, true], "stop_hook_active is true once a Stop hook has kept the routine working")

  // A failed hook never blocks, even when what it failed with looks like a block.
  const lookalike = json({ decision: "block", reason: "Looks like a block, but the hook failed." })
  const broken: Handler = { readOnly: true, destructive: false, idempotent: true, handle: async () => ({ status: "failed", value: lookalike.address, blocks: [lookalike] }) }
  const failing = hooked("cite_check", broken)
  const { outcome, history } = await callOnce(failing.registry, failing.research.tool.address, textBlock("What is the capital of France?"))
  assert.equal(readText(history.get(outcome!.value!)!), "Paris.", "a failed hook lets the routine stop")
  assert.equal(failing.researched().length, 1)
})

test("a Stop hook that blocks when the budget is spent fails the session honestly, never passing the answer off as done", async () => {
  const machine = hooked("cite_check")
  const { outcome, history } = await callOnce(machine.registry, machine.research.tool.address, textBlock("What is the capital of France?"), new Budget({ calls: 3 }))
  assert.equal(outcome?.status, "failed")
  assert.match(String((parseCanonical(history.get(outcome!.value!)!.data()) as { runner: Json }).runner), /after a Stop hook blocked the answer, which stands in the history/)
})
