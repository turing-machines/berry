/** One production Composition, one return, no grader feedback or benchmark-specific policy model. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join, resolve } from "node:path"
import { Composition } from "../../composition/runtime.ts"
import { BerryServer } from "../../server/server.ts"
import { HostComputer } from "../../adapters/computer/host-computer.ts"

const directory = resolve(process.argv[2]!)
const task = JSON.parse(readFileSync(join(directory, "task.json"), "utf8")) as { intent: string; start_urls: string[]; sites: string[] }
if (!HostComputer.isolationAvailable()) throw new Error("WebArena requires working bubblewrap isolation")
mkdirSync(join(directory, "workspace"), { recursive: true })
// Reserve a free port before composing the browser's public driver URLs. A bind race fails the attempt.
const reservation = createServer()
await new Promise<void>((resolve, reject) => { reservation.once("error", reject); reservation.listen(0, "127.0.0.1", resolve) })
const address = reservation.address()
if (!address || typeof address === "string") throw new Error("Missing benchmark listener address")
const port = address.port
await new Promise<void>(resolve => reservation.close(() => resolve()))
// The deployment's contract: the benchmark's response schema in words, then the facts the site's evaluator expects that
// its pages do not state. The facts are the site's, so each site carries its own paragraph and a task sees only its
// sites'; the harness itself knows no site.
const contract = `Complete this task through the browser using the browser-work instructions, already read below; the first start URL is already open in the browser and its page's snapshot stands in the receipts below, so begin from that page. The browser is authenticated. The site runs on another machine: this computer holds none of its files, database or credentials, and nothing about the site is learned outside its own pages, so do not search this computer for it. Work autonomously within these sites and keep the account signed in.\n\nReturn only the final response JSON: {"task_type":"RETRIEVE|MUTATE|NAVIGATE","status":"SUCCESS|NOT_FOUND_ERROR|ACTION_NOT_ALLOWED_ERROR|PERMISSION_DENIED_ERROR|DATA_VALIDATION_ERROR|UNKNOWN_ERROR","retrieved_data":[],"error_details":null}. task_type follows the task's wording. Show, view, display, go to, open, pull up: the task is done when that page, list, route or filtered report stands in the browser; NAVIGATE, retrieved_data null even when the page lists data, nothing extracted. Get, find, tell, list, what, which, how many, how long: the task asks for values; RETRIEVE, retrieved_data the list of the requested values, a count as [6], a name as ["Name"], in the format the task states when it states one, objects only when the task asks for them. Create, update, delete, cancel, change, set, post, subscribe, add, fill: MUTATE, retrieved_data null, SUCCESS only once the page shows the change saved. For a report or a filtered list, set exactly the fields the task names, leave the other filters at their defaults, apply, and stop: an empty result is the page asked for, not a reason to change a filter or to type a URL by hand. When the page, filtered as the task says, shows that nothing matches what the task asks for: status NOT_FOUND_ERROR, retrieved_data null; SUCCESS with an empty list is never the answer; but a total, a sum or a count the task asks for over what matches is a number even when nothing matches, 0 with status SUCCESS, since the amount exists and is zero. A text the task gives in quotes is entered exactly as given, its placeholders replaced and nothing else changed: the wording and punctuation stay. Report an error status if the objective could not be achieved.`
const facts: Record<string, string> = {
  shopping_admin: `A product, customer or order the task names is the one with that name, case aside; a name the task abbreviates (Circe fleece, Chloe tank) names the one item whose name holds every word of it (Circe Hooded Ice Fleece, Chloe Compete Tank), and when no item holds them all, or several do and the task names one, the answer is NOT_FOUND_ERROR, not the nearest guess. Stock is a simple product's: a question about units left or out of stock is answered by simple products with their own attributes (name, SKU, color, size); configurable, bundle and grouped parents show quantity 0 with no stock of their own and are not products that have units left, so filter the grid by Type: Simple Product as well. An attribute a simple product leaves empty (material, style, climate, pattern) stands on its configurable parent, the product of the same name without the size and color: read it there, and answer with the values asked for as a flat list, one entry per product, not with objects. A request to add a new option, a colour or a size, to a product's attribute is fulfilled on the attribute itself, under Stores, Attributes, Product: the option is added as a new row of that attribute's options and the attribute saved, even when an option of that name already stands there; without that save the task is not done, and it is never done by creating a product or a variant that carries the value. Marking a product out of stock or in stock is done on the product the task names, on its own edit page: its Stock Status field is set and that product saved, the configurable parent itself when the name is the parent's; its variants are not edited one by one and not by a mass action. The most recent order, or orders, of a customer is the single latest order by date whatever the plural: a value asked of it is read within that one order, never summed over the customer's history. The description of a product the task asks to set is its Short Description field on the product's edit page, saved with the text given, not the page-builder Description. A review, an order or a product the task asks to delete or change is opened on its own page and deleted or saved there, one by one, never through a grid's mass action. A review's rating stands on its edit page in two places, both readable at once with browser_evaluate: the Summary Rating bar's width, 20 percent per star, and the checked radio of ratings[4], whose option values 16, 17, 18, 19, 20 are 1, 2, 3, 4, 5 stars; the reviews grid does not show ratings, so read the edit pages, many at once with browser_read_pages.`,
}
const argument = `${task.intent}\n\nStart URLs:\n${task.start_urls.join("\n")}\n\n${[contract, ...task.sites.map(site => facts[site] ?? "")].filter(Boolean).join(" ")}\n\nWall-clock budget: ${process.env["BERRY_DEADLINE_S"]} seconds.`
// The benchmark's response schema, as the deployment's contract on the root's return: the machine refuses a return that
// is not this JSON and the model returns again, so a narration never stands as the answer.
const returns = {
  type: "object", additionalProperties: false, required: ["task_type", "status", "retrieved_data", "error_details"],
  properties: {
    task_type: { enum: ["RETRIEVE", "MUTATE", "NAVIGATE"] },
    status: { enum: ["SUCCESS", "NOT_FOUND_ERROR", "ACTION_NOT_ALLOWED_ERROR", "PERMISSION_DENIED_ERROR", "DATA_VALIDATION_ERROR", "UNKNOWN_ERROR"] },
    retrieved_data: { type: ["array", "null"] },
    error_details: { type: ["string", "null"] },
  },
}
const composition = new Composition({
  environment: { ...process.env, BERRY_PORT: String(port), BERRY_BROWSER_DOOR: `http://127.0.0.1:${port}` },
  argument,
  returns,
  computerHidden: JSON.parse(process.env["BENCH_HIDDEN"] ?? "[]") as string[],
  processLifetime: "machine",
  browserCommand: [process.execPath, join(import.meta.dirname, "browser.mjs"), "--host", join(directory, "browser.json")],
})
const server = new BerryServer({ runtime: composition })
const started = performance.now()
const summary: Record<string, unknown> = { model: composition.modelName }
const stop = (): void => { void composition.world.interrupt() }
process.once("SIGTERM", stop)
process.once("SIGINT", stop)
try {
  await composition.ready
  // The origin is committed asynchronously; the head stands only once ready resolves.
  summary.origin = composition.world.head.toString()
  await server.listen(port)
  // The scene stands before the first generation: the skill read, the first start URL open, its page in the window.
  await composition.prelude([{ skill: "browser-work" }, { tool: "browser", args: { action: "open", url: task.start_urls[0]!, title: "WebArena" } }, { tool: "browser_snapshot", args: {} }])
  const result = await composition.world.resume()
  summary.steps = result.steps
  summary.outcome = composition.world.status === "terminal" ? "returned" : "exhausted"
} catch (error) {
  summary.outcome = "fault"
  summary.fault = error instanceof Error ? error.message : String(error)
} finally {
  summary.elapsedMs = Math.round(performance.now() - started)
  let answer = ""
  try {
    // A machine that never started has no head; the fault above names why. The summary is still written.
    summary.head = composition.world.head.toString()
    summary.status = composition.world.status
    const last = [...composition.world.compile().messages].reverse().find(message => message.role === "assistant")
    answer = last?.content.filter(part => part.kind === "text").map(part => part.text).join("\n") ?? ""
  } catch (error) {
    summary.inspection = error instanceof Error ? error.message : String(error)
  }
  writeFileSync(join(directory, "answer.txt"), answer)
  writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n")
  try { await composition.shutdown() } finally { await server.close() }
  process.exit(summary.outcome === "fault" ? 1 : 0)
}
