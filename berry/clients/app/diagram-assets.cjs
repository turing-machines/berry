const { readFileSync, writeFileSync } = require("node:fs")
const { join, dirname } = require("node:path")

// One offline runtime in both the browser frame and the phone's WebView.
module.exports = () => {
  const mermaid = readFileSync(join(dirname(require.resolve("mermaid")), "mermaid.min.js"), "utf8")
  const panzoom = readFileSync(require.resolve("panzoom/dist/panzoom.min.js"), "utf8")
  const output = join(__dirname, "assets/diagram-library.generated.cjs")
  const source = `exports.mermaid = ${JSON.stringify(mermaid)}\nexports.panzoom = ${JSON.stringify(panzoom)}\n`
  let previous
  try { previous = readFileSync(output, "utf8") } catch {}
  if (source !== previous) writeFileSync(output, source)
}
