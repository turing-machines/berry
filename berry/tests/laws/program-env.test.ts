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
    LOG: "debug",
    LOG_FORMAT: "json",
    OPENROUTER_API_KEY: "machine-cred",
    OPENAI_API_KEY: "machine-cred",
    PATH: "/usr/bin",
    HOME: "/home/user",
    LANG: "C.UTF-8",
    USER_API_KEY: "user-cred",
  })
  assert.deepEqual(composed, {
    PATH: "/usr/bin",
    HOME: "/home/user",
    LANG: "C.UTF-8",
    USER_API_KEY: "user-cred",
  })
})
