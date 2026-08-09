import { test } from "node:test"
import assert from "node:assert/strict"
import type { ContentMessage } from "../../core/message.ts"
import { isFault } from "../../core/fault.ts"
import { projectMessageProgram } from "../../aci/program.ts"

const msg = (text: string): ContentMessage => ({ role: "user", parts: [{ kind: "text", text }] })

test("§13.2 one text part beginning #! is the program whole", () => {
  assert.equal(projectMessageProgram(msg("#!/bin/sh\necho hi")), "#!/bin/sh\necho hi")
})

test("§13.2 prose may stand around the single fence; only the transient program text omits it", () => {
  const text = "This tool greets.\n\n```bash\n#!/bin/sh\necho hi\n```\n\nUse sparingly."
  assert.equal(projectMessageProgram(msg(text)), "#!/bin/sh\necho hi")
})

test("§13.2 multiple, stray or unterminated fences fault — never guessed", () => {
  const two = "```\n#!/bin/sh\n```\ntext\n```\n#!/bin/sh\n```"
  assert.throws(() => projectMessageProgram(msg(two)), (e: unknown) => isFault(e) && e.fault.code === "program_fence_multiple")
  const unterminated = "prose\n```bash\n#!/bin/sh\necho hi"
  assert.throws(
    () => projectMessageProgram(msg(unterminated)),
    (e: unknown) => isFault(e) && e.fault.code === "program_fence_unterminated",
  )
  const notProgram = "prose\n```\necho no shebang\n```"
  assert.throws(
    () => projectMessageProgram(msg(notProgram)),
    (e: unknown) => isFault(e) && e.fault.code === "program_fence_not_program",
  )
})

test("§13.2 a block that is no program faults instead of being coerced", () => {
  assert.throws(() => projectMessageProgram(msg("just prose")), (e: unknown) => isFault(e) && e.fault.code === "program_invalid")
  const twoParts: ContentMessage = {
    role: "user",
    parts: [{ kind: "text", text: "#!/bin/sh" }, { kind: "text", text: "more" }],
  }
  assert.throws(() => projectMessageProgram(twoParts), (e: unknown) => isFault(e) && e.fault.code === "program_invalid")
})
