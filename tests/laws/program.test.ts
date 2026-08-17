import { test } from "node:test"
import assert from "node:assert/strict"
import type { ContentMessage } from "../../core/message.ts"
import { isFault } from "../../core/fault.ts"
import { projectMessageProgram, projectSpawnMessageProgram } from "../../mmi/program.ts"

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

test("§13.2 at the spawn seat ONE line IS a command — the machine performs the wrapper it once dictated", () => {
  // The witness: a live model spawned this exact line, was refused with
  // a hint spelling out `#!/bin/sh` + `exec <command> "$@"`, and burned
  // passes writing throwaway wrapper scripts the machine can write
  // itself — a deterministic hint is the machine's own job.
  const line = "node node_modules/@playwright/mcp/cli.js --headless --isolated --no-sandbox --browser chromium --port 8765"
  assert.equal(projectSpawnMessageProgram(msg(line)), `#!/bin/sh\nexec ${line} "$@"\n`)
  // a bare host binary and a workspace path are the same reading — sh
  // answers for what the line names, from the workspace, at run time
  assert.equal(projectSpawnMessageProgram(msg("playwright-mcp")), '#!/bin/sh\nexec playwright-mcp "$@"\n')
  assert.equal(projectSpawnMessageProgram(msg("pw-mcp/pw-daemon.sh")), '#!/bin/sh\nexec pw-mcp/pw-daemon.sh "$@"\n')
  // trailing whitespace is the author's newline habit, never a second line
  assert.equal(projectSpawnMessageProgram(msg("node server.js\n")), '#!/bin/sh\nexec node server.js "$@"\n')
  // an operator line keeps the shell ALIVE — exec would murder the rest
  // of the line at the first command: the live ticker became bare sleep
  // and exited wordless while the model waited for INSTALL_TICK
  assert.equal(projectSpawnMessageProgram(msg('sleep 180 && echo "INSTALL_TICK"')), '#!/bin/sh\nsleep 180 && echo "INSTALL_TICK"\n')
  assert.equal(projectSpawnMessageProgram(msg("node server.js > out.log")), "#!/bin/sh\nnode server.js > out.log\n")
  // a #! text and a fenced program pass through the same strict road
  assert.equal(projectSpawnMessageProgram(msg("#!/bin/sh\necho hi")), "#!/bin/sh\necho hi")
  assert.equal(projectSpawnMessageProgram(msg("prose\n```sh\n#!/bin/sh\necho hi\n```")), "#!/bin/sh\necho hi")
})

test("§13.2 the strict reader keeps routing and glimpses honest — a prose line stays a prompt, never a coerced command", () => {
  // routeOf and glimpseOf read through THIS reader: a single-line prose
  // entry is an agent's prompt (the Model route), and every assistant
  // one-liner must not wear a program glimpse.
  assert.throws(() => projectMessageProgram(msg("just prose")), (e: unknown) => isFault(e) && e.fault.code === "program_invalid")
  assert.throws(
    () => projectMessageProgram(msg("just prose\nover two lines")),
    (e: unknown) => isFault(e) && e.fault.code === "program_invalid",
  )
  const twoParts: ContentMessage = {
    role: "user",
    parts: [{ kind: "text", text: "#!/bin/sh" }, { kind: "text", text: "more" }],
  }
  assert.throws(() => projectMessageProgram(twoParts), (e: unknown) => isFault(e) && e.fault.code === "program_invalid")
  // the refusal teaches every road, the spawn command lane included
  assert.throws(
    () => projectSpawnMessageProgram(msg("prose\nand more prose")),
    (e: unknown) => {
      assert.ok(isFault(e))
      const hint = String((e.fault.detail as { hint?: unknown })?.hint)
      assert.ok(hint.includes("a single line runs as a command"), "the command lane is taught in the refusal")
      return true
    },
  )
})
