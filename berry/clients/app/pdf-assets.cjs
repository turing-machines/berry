const { readFileSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")

// Metro ships the same offline PDF.js runtime to every Glass platform.
module.exports = () => {
  const main = readFileSync(require.resolve("pdfjs-dist/legacy/build/pdf.min.mjs"), "utf8")
  const worker = readFileSync(require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"), "utf8")
  const output = join(__dirname, "assets/pdf-library.generated.cjs")
  const source = `exports.main = ${JSON.stringify(main)}\nexports.worker = ${JSON.stringify(worker)}\n`
  let previous
  try { previous = readFileSync(output, "utf8") } catch {}
  if (source !== previous) writeFileSync(output, source)
}
