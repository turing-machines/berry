import { Composition } from "./composition/runtime.ts"
import { Environment } from "./utils/env.ts"
import { fileURLToPath } from "node:url"

const [model, ...words] = process.argv.slice(2)
const input = words.join(" ")
if (model === undefined || model === "" || input === "") throw new Error('usage: node live.ts <catalog-model> "<input>"')

const environment = new Environment({ ...process.env, BERRY_MODEL: model, BERRY_DIR: ".berry-live" })
environment.load(fileURLToPath(new URL("../.env", import.meta.url)))
const composition = new Composition({ environment: environment.snapshot() })
try {
  await composition.ready
  const result = await composition.world.input([{ kind: "text", text: input }])
  const context = composition.world.compile()
  const answer = [...context.messages].reverse().find((message) => message.role === "assistant")?.content ?? ""
  process.stdout.write(`${result.head}\n${answer}\n`)
} finally {
  await composition.shutdown()
}
