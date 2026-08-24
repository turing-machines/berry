#!/usr/bin/env node
import { createInterface } from "node:readline"

const tools = [{
  name: "echo",
  description: "Return value.",
  inputSchema: { type: "object", properties: { value: { type: "boolean" } }, required: ["value"], additionalProperties: false },
}, {
  name: "image",
  description: "Return bytes.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
}]

const lines = createInterface({ input: process.stdin })
lines.on("line", (line) => {
  const message = JSON.parse(line)
  if (message.id === undefined) return
  let result
  if (message.method === "initialize") result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
  else if (message.method === "tools/list") result = { tools }
  else if (message.method === "tools/call" && message.params.name === "image") result = { content: [{ type: "image", mimeType: "image/png", data: "AQID" }] }
  else if (message.method === "tools/call") result = { content: [{ type: "text", text: JSON.stringify(message.params.arguments) }] }
  else {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "unknown method" } })}\n`)
    return
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`)
})
