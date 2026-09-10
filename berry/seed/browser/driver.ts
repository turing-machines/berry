import { chromium, type Browser, type Page } from "playwright-core"
import { parseJson } from "../../utils/parse-json.cjs"
import { errorMessage } from "../../utils/errors.cjs"

const INPUT_BYTES = 1_048_576
const OUTPUT_BYTES = 1_048_576
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (argument: string, code: string) => (page: Page) => Promise<unknown>

type Reply = Readonly<{ id: string | number | null; ok: boolean; result?: unknown; error?: string; indeterminate?: true }>
type Request = Readonly<{ id: string | number; code: string; timeoutMs: number }>

const request = (value: unknown): Request => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Send one JSON object with id and code per line")
  const fields = value as Record<string, unknown>
  if (Object.keys(fields).some(key => !["id", "code", "timeoutMs"].includes(key))) throw new Error("A browser command accepts only id, code and optional timeoutMs")
  const id = fields["id"]
  if (!(typeof id === "string" && id.length > 0 && id.length <= 128) && !(typeof id === "number" && Number.isSafeInteger(id))) throw new Error("id must be a nonempty string of at most 128 characters or a safe integer")
  const code = fields["code"]
  if (typeof code !== "string" || code.trim() === "" || Buffer.byteLength(code) > 65_536) throw new Error("code must be a nonempty async function body of at most 65536 bytes; page is supplied")
  const timeoutMs = fields["timeoutMs"] ?? 20_000
  if (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw new Error("timeoutMs must be an integer in 1..60000")
  return { id, code, timeoutMs }
}

/** One process owns one attached page; command failure never becomes empty data. */
export class BrowserDriver {
  readonly #page: Page
  readonly #send: (reply: Reply) => void
  #ended = false

  constructor(page: Page, send: (reply: Reply) => void) {
    this.#page = page
    this.#send = send
  }

  get ended(): boolean { return this.#ended }

  async execute(line: string): Promise<void> {
    if (this.#ended) return
    let call: Request
    let script: (page: Page) => Promise<unknown>
    try {
      call = request(parseJson(line))
      script = new AsyncFunction("page", call.code)
    } catch (error) {
      this.#send({ id: null, ok: false, error: errorMessage(error) })
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => script(this.#page)),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            this.#ended = true
            reject(new Error(`Browser command exceeded ${call.timeoutMs} ms; the driver is ending. Inspect the page before retrying. Use shorter steps or set timeoutMs (at most 60000) alongside id and code; stdin waitMs only waits for output.`))
          }, call.timeoutMs)
        }),
      ])
      const reply = { id: call.id, ok: true, result: result ?? null }
      if (Buffer.byteLength(JSON.stringify(reply)) > OUTPUT_BYTES) throw new Error("Browser result exceeds 1048576 bytes; save the data to a file and return its path")
      this.#send(reply)
    } catch (error) {
      this.#send({ id: call.id, ok: false, error: errorMessage(error), indeterminate: true })
    } finally { clearTimeout(timer) }
  }

  async read(input: AsyncIterable<Uint8Array>): Promise<void> {
    let buffer = Buffer.alloc(0)
    for await (const chunk of input) {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > INPUT_BYTES) throw new Error("Browser input exceeds 1048576 bytes")
      for (let end = buffer.indexOf(10); end >= 0; end = buffer.indexOf(10)) {
        const line = buffer.subarray(0, end).toString("utf8")
        buffer = buffer.subarray(end + 1)
        if (line.trim() !== "") await this.execute(line)
        if (this.#ended) return
      }
    }
    if (buffer.toString("utf8").trim() !== "") throw new Error("Browser command was not terminated by a newline")
  }
}

const run = async (): Promise<void> => {
  const endpoint = process.argv[2]
  if (process.argv.length !== 3 || endpoint === undefined || !/^wss?:\/\//.test(endpoint)) throw new Error("Usage: node \"$BERRY_BROWSER_DRIVER\" <browser driver WebSocket URL>")
  let browser: Browser | undefined
  let closing = false
  const close = async (code: number): Promise<void> => {
    if (closing) return
    closing = true
    // A dead counterpart cannot hold the Computer's stop or command deadline.
    const force = setTimeout(() => process.exit(code), 1_000)
    try { await browser?.close() } finally { clearTimeout(force); process.exit(code) }
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { void close(0) })
  try {
    browser = await chromium.connectOverCDP(endpoint, { noDefaults: true, timeout: 20_000 })
    browser.on("disconnected", () => {
      if (!closing) {
        process.stderr.write("Desktop browser disconnected; start the driver again after its host reconnects\n")
        void close(1)
      }
    })
    const page = browser.contexts()[0]?.pages()[0]
    if (page === undefined) throw new Error("The Desktop endpoint has no page")
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(20_000)
    process.stdout.write(`${JSON.stringify({ ready: true, url: page.url(), title: await page.title() })}\n`)
    const driver = new BrowserDriver(page, reply => { process.stdout.write(`${JSON.stringify(reply)}\n`) })
    await driver.read(process.stdin)
    await close(driver.ended ? 1 : 0)
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`)
    await close(1)
  }
}

if (import.meta.main) await run()
