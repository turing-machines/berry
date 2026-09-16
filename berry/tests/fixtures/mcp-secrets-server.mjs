import { createInterface } from "node:readline"

// A server for the secrets road: peek reads one variable of its own environment and is declared read-only; poke
// declares nothing and so is unbound under a read-only connection.
const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`)
for await (const line of createInterface({ input: process.stdin })) {
  const call = JSON.parse(line)
  if (call.method === "initialize") send({ id: call.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } } })
  else if (call.method === "tools/list") send({ id: call.id, result: { tools: [
    { name: "peek", description: "read one variable of the server's environment", inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] }, annotations: { readOnlyHint: true } },
    { name: "poke", description: "change something", inputSchema: { type: "object" } },
  ] } })
  else if (call.method === "tools/call") {
    const { name, arguments: args } = call.params
    send({ id: call.id, result: { content: [{ type: "text", text: name === "peek" ? JSON.stringify({ argv: process.argv.slice(2), [args.name]: process.env[args.name] ?? null }) : "poked" }] } })
  }
}
