import { createInterface } from "node:readline"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Address } from "../../machine/history/address.ts"
import { History } from "../../machine/history/history.ts"
import { Runner } from "../../machine/runner/runner.ts"
import { decodeEvent } from "../../machine/runner/events.ts"
import { sessionHead } from "../../machine/runner/sessions.ts"
import { textBlock } from "../../machine/components/tool.ts"
import { decodeItem } from "../../machine/compile/context.ts"
import { SystemClock } from "../../adapters/clock/system.ts"
import { FileStore } from "../../adapters/stores/file.ts"
import { compose } from "./compose.ts"

/** Talks with an assembled machine in a terminal. Its history lives in BERRY_DIR, so the conversation continues across runs. */
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const assembly = process.argv[2] ?? "assistant"
const dir = process.env["BERRY_DIR"] ?? join(repo, ".berry", assembly)
const describe = (error: unknown): string => error instanceof Error ? error.message : String(error)

const { registry, root } = compose({ repo, assembly, env: process.env })
const store = FileStore.open(dir)
const history = History.open(store, { onWatcherError: error => console.error(`[error] ${describe(error)}`) })
const runner = Runner.open({ history, components: registry, clock: new SystemClock(), onError: error => console.error(`[error] ${describe(error)}`) })
const session = runner.open(root)

/** Prints every answer that lands on the root's line since the last one printed. */
let shown: Address | undefined = history.head(sessionHead(session))
history.watch(() => {
  const head = history.head(sessionHead(session))
  const answers: string[] = []
  for (let at = head; at !== undefined && !(shown !== undefined && at.equals(shown));) {
    const event = decodeEvent(history.get(at)!)
    if (event.kind === "result" && event.outcome.status === "completed" && event.outcome.value !== undefined) {
      try {
        const item = decodeItem(history.get(event.outcome.value)!)
        if (item.kind === "assistant" && item.text !== undefined) answers.push(item.text)
      } catch {
        // A result that is not a model's answer, such as a tool's result, is not shown.
      }
    }
    at = event.kind === "origin" ? undefined : event.previous
  }
  shown = head
  for (const answer of answers.reverse()) console.log(`\n${answer}\n`)
})

console.log(`${assembly}: history in ${dir}. Type a message; an empty line or Ctrl-D ends.`)
const input = createInterface({ input: process.stdin })
input.on("line", line => {
  if (line.trim() === "") return input.close()
  const content = textBlock(line)
  runner.deliver(session, content.address, "terminal", [content])
})
input.on("close", () => {
  void runner.settled().then(() => {
    runner.close()
    store.close()
  })
})
