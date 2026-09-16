import { createInterface } from "node:readline"
import { appendFileSync } from "node:fs"
import { parseJson } from "../../utils/parse-json.cjs"

let initialized = false
const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`)
for await (const line of createInterface({ input: process.stdin })) {
  const call = parseJson(line)
  if (call.method === "initialize") {
    send({ id: call.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } } })
  } else if (call.method === "notifications/initialized") initialized = true
  else if (call.method === "tools/list") {
    if (!initialized) process.exit(2)
    send({ id: call.id, result: { tools: (call.params.cursor ? ["image", "large", "slow", "die", "browser_click", "browser_snapshot"] : ["echo", "error"]).map(name => ({ name, description: name, inputSchema: name === "error" ? { type: "object", properties: { reason: { type: "string", description: "why it fails" } }, required: ["reason"] } : { type: "object" } })), ...(call.params.cursor ? {} : { nextCursor: "second" }) } })
  } else if (call.method === "tools/call") {
    const { name, arguments: args } = call.params
    appendFileSync("calls.jsonl", `${JSON.stringify({ name, args })}\n`)
    if (name === "slow") { await new Promise(resolve => setTimeout(resolve, 2000)); continue }
    if (name === "die") process.exit(3)
    const result = name === "image" ? { content: [{ type: "image", mimeType: "image/png", data: "AQID" }] }
      : name === "large" ? { content: [{ type: "text", text: "x".repeat(300000) }] }
      : name === "error" ? { isError: true, content: [{ type: "text", text: "Foreign refusal" }] }
      : name === "browser_click" ? { isError: true, content: [{ type: "text", text: "### Error\nError: Ref e65 not found in the current page snapshot. Try capturing new snapshot." }] }
      : name === "browser_snapshot" ? { content: [{ type: "text", text: "### Page\n- Page URL: http://shop.example/admin\n### Snapshot\n- button \"Search\" [ref=e70]" }] }
      : { content: [{ type: "text", text: JSON.stringify(args) }] }
    send({ id: call.id, result })
  }
}
