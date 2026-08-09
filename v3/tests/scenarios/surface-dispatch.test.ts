import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HostComputer } from "../../adapters/computer/host.ts"
import { ScriptedLlm, call, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor, type PathEntry } from "../helpers/rig.ts"
import { readPatch } from "../../app/src/spec.ts"

/** The record itself, not its one-line projection: a refusal lives in the
 * call block's fault, and a tool's answer in the result's parts. */
const bodyOf = (entry: PathEntry): string => JSON.stringify(entry.payload)

/**
 * The loop a screen needs to WORK: an act on a rendered surface runs a
 * user tool with no model pass at all, and the tool's answer is a write
 * into the card it names. The model is woken only by what needs it.
 *
 * The counter this witness runs is the smallest shape of it: press, the
 * machine executes, the card shows the new total, and the transcript gains
 * one call and one result — no generated prose, no spent turn.
 */
const COUNTER = [
  "#!/usr/bin/env node",
  "let input = ''",
  "for await (const chunk of process.stdin) input += chunk",
  "const { screen, by, event } = JSON.parse(input || '{}')",
  // The tool writes back into the card that CALLED it: the act rides in,
  // so no author had to know an id that did not exist when they wrote it.
  "process.stdout.write(JSON.stringify({ screen: { at: screen, data: { total: Number(by) + 1, by: event.name } } }))",
].join("\n")

test("a surface act runs its tool with no model pass, and the answer writes into the card", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "berry-dispatch-"))
  const computer = new HostComputer({ workspace, stopGraceMs: 500 })
  const llm = new ScriptedLlm([
    // The model equips the surface once: a tool the SCREEN may dispatch.
    turn([
      say(COUNTER),
      call("sys_ref", { name: "program/counter" }),
      call("sys_bind", {
        key: "tools/bump",
        at: { ref: "program/counter" },
        value: {
          description: "Raise the counter and write the new total into the card.",
          input: { type: "object", properties: { at: { type: "string" }, by: { type: "number" } } },
          visibility: ["model", "surface"],
        },
      }),
    ]),
    turn([say("The counter is equipped.")], contextHas("tools/bump")),
  ])
  const rig = makeRig(llm, computer)
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "equip a counter")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()
  const before = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)

  // The act: a screen dispatching its own tool. No script remains, so any
  // model pass at all would fail the run — the machine must answer alone.
  const card = before.find((entry) => entry.role === "assistant")!.id
  await rig.machine.submitJson(
    MAIN,
    { screen: { block: card }, event: { name: "bump", call: "bump", args: { by: 1 } } },
    "screen",
  )
  await waitFor(async () => {
    const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
    return path.some((entry) => entry.role === "tool_result" && bodyOf(entry).includes("total"))
  }, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const added = path.slice(before.length)
  // Exactly the act, the call and the result — and not one assistant block.
  assert.deepEqual(
    added.map((entry) => entry.role),
    ["user", "tool_call", "tool_result"],
    `a dispatch spends no pass, observed: ${added.map((e) => e.role).join(",")}`,
  )
  const result = added[added.length - 1]!
  assert.equal((result.payload as { [k: string]: unknown })["status"], "ok")
  // The answer IS a write into the card: the same envelope, data only,
  // spoken through the tool's own stdout where a Computer tool speaks.
  const spoken: string[] = []
  for (const part of ((result.payload as { [k: string]: { block?: string }[] })["parts"] ?? [])) {
    if (part.block === undefined) continue
    const record = (await rig.machine.block(part.block as never))?.payload as
      | { part?: { kind?: string; text?: string } }
      | undefined
    if (record?.part?.kind === "text" && typeof record.part.text === "string") spoken.push(record.part.text)
  }
  assert.equal(spoken.length, 1, "the tool answered once")
  // The act rode in: the tool named the card without being told its id,
  // and the act's own name came with it.
  assert.deepEqual(readPatch(JSON.parse(spoken[0]!) as never), { at: card, data: { total: 2, by: "bump" } })
})

test("a tool the surface may not call is refused with the mending act, and the model takes the repair turn", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "berry-refuse-"))
  const computer = new HostComputer({ workspace, stopGraceMs: 500 })
  const llm = new ScriptedLlm([
    turn([
      say(COUNTER),
      call("sys_ref", { name: "program/counter" }),
      call("sys_bind", {
        key: "tools/bump",
        at: { ref: "program/counter" },
        value: {
          description: "Raise the counter.",
          input: { type: "object", properties: { at: { type: "string" } } },
        },
      }),
    ]),
    turn([say("Equipped, model-only.")], contextHas("tools/bump")),
    // The repair turn: the fault stands in the window, and the model reads it.
    turn([say("That tool is mine alone; I will re-bind it for the screen.")], contextHas("tool_not_surface_callable")),
  ])
  const rig = makeRig(llm, computer)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "equip a counter")
  await waitFor(async () => llm.remaining() === 1, 15_000)
  await rig.machine.idle()

  const before = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const card = before.find((entry) => entry.role === "assistant")!.id
  await rig.machine.submitJson(
    MAIN,
    { screen: { block: card }, event: { name: "bump", call: "bump", args: { at: card } } },
    "screen",
  )
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const refused = path.find((entry) => entry.role === "tool_call" && bodyOf(entry).includes("tool_not_surface_callable"))
  assert.ok(refused !== undefined, "the refusal is a record, never a silence")
  // The refusal TEACHES the mending act at the point of failure.
  assert.match(bodyOf(refused), /visibility/)
  assert.match(bodyOf(refused), /re-bind/)
  assert.equal(path[path.length - 1]!.text, "That tool is mine alone; I will re-bind it for the screen.")
})

test("a systool is never surface-callable, whatever a screen asks for", async () => {
  const llm = new ScriptedLlm([
    turn([say("ready")]),
    turn([say("A screen may not reach my own gestures.")], contextHas("tool_not_surface_callable")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "hello")
  await waitFor(async () => llm.remaining() === 1, 15_000)
  await rig.machine.idle()

  const before = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const card = before.find((entry) => entry.role === "assistant")!.id
  await rig.machine.submitJson(
    MAIN,
    { screen: { block: card }, event: { name: "read", call: "sys_read", args: { at: card } } },
    "screen",
  )
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const refused = path.find((entry) => entry.role === "tool_call" && bodyOf(entry).includes("tool_not_surface_callable"))
  assert.ok(refused !== undefined, "the systool refusal is decided where systool-ness is decided")
  assert.match(bodyOf(refused), /systool/)
})
