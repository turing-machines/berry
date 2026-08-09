import { test } from "node:test"
import assert from "node:assert/strict"
import { isFault } from "../../core/fault.ts"
import { decodeMessage } from "../../core/message.ts"
import { deriveRoute, projectMessageProgram } from "../../aci/program.ts"

const decoder = new TextDecoder()

const contentMessage = (text: string) => {
  const message = decodeMessage({ role: "assistant", parts: [{ kind: "text", text }] })
  if (message.role !== "assistant") throw new Error("unreachable")
  return message
}

test("a raw shebang text part projects as the whole program", () => {
  const program = projectMessageProgram(contentMessage("#!/bin/sh\necho hi\n"))
  assert.equal(decoder.decode(program!), "#!/bin/sh\necho hi\n")
})

test("one fenced shebang projects the fence body; the prose and outer fence stay out of the bytes", () => {
  const text = "Here is the indexer program:\n```sh\n#!/bin/sh\necho indexed\n```\nRun it when ready."
  const program = projectMessageProgram(contentMessage(text))
  assert.equal(decoder.decode(program!), "#!/bin/sh\necho indexed")
})

test("raw and singly-fenced shebang messages project to the same program bytes", () => {
  const raw = projectMessageProgram(contentMessage("#!/bin/sh\necho same"))
  const fenced = projectMessageProgram(contentMessage("prose\n```\n#!/bin/sh\necho same\n```"))
  assert.equal(decoder.decode(raw!), decoder.decode(fenced!))
})

test("multiple program fences are never guessed between", () => {
  const text = "```\n#!/bin/sh\necho one\n```\nand\n```\n#!/bin/sh\necho two\n```"
  assert.throws(
    () => projectMessageProgram(contentMessage(text)),
    (e: unknown) => isFault(e) && e.fault.code === "program_fence_malformed",
  )
})

test("an unterminated program fence faults instead of falling through", () => {
  assert.throws(
    () => projectMessageProgram(contentMessage("```\n#!/bin/sh\necho oops")),
    (e: unknown) => isFault(e) && e.fault.code === "program_fence_malformed",
  )
})

test("ordinary prose without a shebang is simply not a program", () => {
  assert.equal(projectMessageProgram(contentMessage("just a plan, no program")), undefined)
})

test("route derivation: blob -> Computer, program message -> Computer, plain message -> LLM entry", () => {
  assert.deepEqual(deriveRoute("blob", undefined), { kind: "computer", program: "blob" })
  const llm = deriveRoute("message", contentMessage("You are a careful researcher."))
  assert.deepEqual(llm, { kind: "llm" })
  const computer = deriveRoute("message", contentMessage("#!/bin/sh\necho tool"))
  assert.equal(computer.kind, "computer")
  assert.throws(() => deriveRoute("process", undefined), (e: unknown) => isFault(e) && e.fault.code === "action_not_executable")
})
