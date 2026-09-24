import { createInterface } from "node:readline"
import { appendFileSync } from "node:fs"
import { parseJson } from "../../utils/parse-json.cjs"

let initialized = false
/** A page as the pinned Playwright MCP snapshots it: bare wrappers, cursor hints, references on every node. */
const PAGE = `- generic [active] [ref=e1]:
  - generic [ref=e2]:
    - heading "Orders" [level=1] [ref=e4]
    - link "Filters" [ref=e3] [cursor=pointer]:
      - /url: "#"
`
/** A grid page: a table with its header and twelve rows, and a listbox of thirty options. */
const GRID = `- generic [active] [ref=g1]:
  - heading "Orders" [level=1] [ref=g2]
  - table [ref=g3]:
    - rowgroup [ref=g4]:
      - row "ID Name" [ref=g5]:
        - columnheader "ID" [ref=g6]
        - columnheader "Name" [ref=g7]
    - rowgroup [ref=g8]:
${Array.from({ length: 12 }, (_, i) => `      - row "${i + 1} Order ${i + 1}" [ref=g${10 + i}]:\n        - cell "${i + 1}" [ref=g${30 + i}]\n        - cell "Order ${i + 1}" [ref=g${50 + i}]:\n          - link "Edit" [ref=g${70 + i}]`).join("\n")}
  - listbox "Status" [ref=g90]:
${Array.from({ length: 30 }, (_, i) => `    - option "Status ${i + 1}" [ref=g${100 + i}]`).join("\n")}
`
const pageOf = (url, snapshot) => `### Ran Playwright code\n\`\`\`js\nawait page.goto('${url}');\n\`\`\`\n### Page\n- Page URL: ${url}\n- Page Title: Orders\n### Snapshot\n\`\`\`yaml\n${snapshot}\`\`\``
const LINKS = [{ text: "Sales › Orders", href: "http://shop.example/admin/sales/order/" }, { text: "Reports", href: "http://shop.example/admin/reports/" }]
const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`)
for await (const line of createInterface({ input: process.stdin })) {
  const call = parseJson(line)
  if (call.method === "initialize") {
    send({ id: call.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } } })
  } else if (call.method === "notifications/initialized") initialized = true
  else if (call.method === "tools/list") {
    if (!initialized) process.exit(2)
    send({ id: call.id, result: { tools: (call.params.cursor ? ["image", "large", "slow", "die", "browser_click", "browser_snapshot", "browser_navigate", "browser_evaluate", "browser_type", "browser_fill_form", "browser_close"] : ["echo", "error"]).map(name => ({ name, description: name, inputSchema: name === "error" ? { type: "object", properties: { reason: { type: "string", description: "why it fails" } }, required: ["reason"] } : { type: "object" } })), ...(call.params.cursor ? {} : { nextCursor: "second" }) } })
  } else if (call.method === "tools/call") {
    const { name, arguments: args } = call.params
    appendFileSync("calls.jsonl", `${JSON.stringify({ name, args })}\n`)
    if (name === "slow") { await new Promise(resolve => setTimeout(resolve, 2000)); continue }
    if (name === "die") process.exit(3)
    const result = name === "image" ? { content: [{ type: "image", mimeType: "image/png", data: "AQID" }] }
      : name === "large" ? { content: [{ type: "text", text: "x".repeat(300000) }] }
      : name === "error" ? { isError: true, content: [{ type: "text", text: "Foreign refusal" }] }
      : name === "browser_click" && args?.target === "e77" ? { isError: true, content: [{ type: "text", text: "### Error\nTimeoutError: browserBackend.callTool: Timeout 5000ms exceeded.\nCall log:\n  - waiting for locator('aria-ref=e77')\n    - locator resolved to <button class=\"button\">Create submission</button>\n  - attempting click action\n    - performing click action\n    - click action done\n  - waiting for scheduled navigations to finish\n" }] }
      : name === "browser_click" && args?.target !== "e3" && args?.target !== "f1e65" ? { isError: true, content: [{ type: "text", text: `### Error\nError: Ref ${args?.target} not found in the current page snapshot. Try capturing new snapshot.` }] }
      : name === "browser_fill_form" && Array.isArray(args?.fields) && args.fields.some(field => field?.target === "e78") ? { isError: true, content: [{ type: "text", text: "### Error\nError: Ref e78 not found in the current page snapshot. Try capturing new snapshot." }] }
      : name === "browser_click" ? { content: [{ type: "text", text: `### Ran Playwright code\n\`\`\`js\nawait page.getByRole('button', { name: 'Filters' }).click();\n\`\`\`\n### Page\n- Page URL: http://shop.example/admin/orders\n- Page Title: Orders\n### Snapshot\n\`\`\`yaml\n${PAGE}    - generic [ref=e9]: 3 records found\n\`\`\`` }] }
      : name === "browser_navigate" ? { content: [{ type: "text", text: pageOf(String(args?.url ?? "http://shop.example/admin/orders").includes("/other-origin") ? "http://other.example/x" : String(args?.url ?? "http://shop.example/admin/orders"), String(args?.url ?? "").includes("/grid") ? GRID : PAGE) }] }
      : name === "browser_evaluate" && String(args?.function ?? "").includes("nav a[href]") ? { content: [{ type: "text", text: `### Result\n${JSON.stringify(LINKS, null, 2)}\n### Ran Playwright code\n\`\`\`js\nawait page.evaluate(links);\n\`\`\`` }] }
      : name === "browser_evaluate" && String(args?.function ?? "").includes("throw") ? { isError: true, content: [{ type: "text", text: "### Result\nError: thrown on the page" }] }
      : name === "browser_evaluate" ? { content: [{ type: "text", text: "### Result\n42\n### Ran Playwright code\n```js\nawait page.evaluate('() => 42');\n```" }] }
      : name === "browser_type" ? { content: [{ type: "text", text: "### Ran Playwright code\n```js\nawait page.locator('#filter').fill('WT');\n```" }] }
      : name === "browser_snapshot" ? { content: [{ type: "text", text: `### Page\n- Page URL: http://shop.example/admin/orders\n- Page Title: Orders\n### Snapshot\n\`\`\`yaml\n${PAGE}    - button "Search" [ref=e70] [cursor=pointer]\n    - button "Filters" [ref=f1e65]\n    - textbox "Attribute Code" [ref=f1e78]\n    - generic [ref=e9]: 3 records found\n\`\`\`` }] }
      : { content: [{ type: "text", text: JSON.stringify(args) }] }
    send({ id: call.id, result })
  }
}
