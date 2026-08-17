import { test } from "node:test"
import assert from "node:assert/strict"
import { programEnv } from "../../composition/main.ts"

test("§11.3 the machine's own knobs never reach a program; the host's environment and the user's credentials pass", () => {
  // The live tape exactly: the machine ran under PORT=4400 (its own
  // door) plus its model credentials and logging dials; a spawned
  // hello-world server inherited that PORT and died EADDRINUSE against
  // the machine itself. The seal strips exactly what composition
  // consumes — machine.md's "a credential in the environment + a
  // program" road stays open for everything the user exported.
  const composed = programEnv({
    PORT: "4400",
    BERRY_DIR: ".",
    BERRY_MODEL: "some/model",
    BERRY_BASE_URL: "https://example.invalid",
    BERRY_ORIGINS: "https://example.invalid",
    BERRY_CAST: "on", // once read by composition yet absent from the subtraction list — every program inherited it
    LOG: "debug",
    LOG_FORMAT: "json",
    OPENROUTER_API_KEY: "machine-cred",
    OPENAI_API_KEY: "machine-cred",
    PATH: "/usr/bin",
    HOME: "/home/user",
    LANG: "C.UTF-8",
    USER_API_KEY: "user-cred",
    // The program-facing seams stay visible: consumed only to be
    // re-stated, the operator's exported value winning (§21/§10.6).
    BERRY_URL: "http://127.0.0.1:4400",
    RECALL_URL: "http://127.0.0.1:7787",
  })
  assert.deepEqual(composed, {
    PATH: "/usr/bin",
    HOME: "/home/user",
    LANG: "C.UTF-8",
    USER_API_KEY: "user-cred",
    BERRY_URL: "http://127.0.0.1:4400",
    RECALL_URL: "http://127.0.0.1:7787",
  })
})

test("§11.3 ONE environment reader: every knob composition consumes goes through the table the seal subtracts", async () => {
  // Consumption and subtraction derive from the same list, so a knob
  // read below cannot ride into a spawned program unlisted. The
  // witness pins the shape: the only `process.env` touches in the
  // composition source are the reader itself and the two lawful
  // whole-environment sites (the redactor's needle sweep, the seal).
  const { readFile } = await import("node:fs/promises")
  const source = await readFile(new URL("../../composition/main.ts", import.meta.url), "utf8")
  const reads = source.split("\n").filter((line) => line.includes("process.env") && !line.trimStart().startsWith("*") && !line.trimStart().startsWith("//"))
  assert.deepEqual(
    reads.map((line) => line.trim()),
    [
      'const knob = (name: MachineKnob): string | undefined => process.env[name]',
      "const redactor = buildRedactor(process.env)",
      "...programEnv(process.env),",
    ],
    "a bracketed process.env read outside knob() is a knob the seal cannot see",
  )
})
