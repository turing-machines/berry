import assert from "node:assert/strict"
import test from "node:test"
import { pdfText } from "../adapters/documents/pdf-text.ts"
import { isPdf } from "../utils/media.ts"

/** A small valid PDF with the given lines of text on one page. */
export function pdfDocument(lines: readonly string[]): Uint8Array {
  const content = lines.map((line, index) => `BT /F1 14 Tf 40 ${200 - index * 20} Td (${line.replace(/[\\()]/g, "\\$&")}) Tj ET`).join("\n")
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 240] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${content.length} >>\nstream\n${content}\nendstream`]
  let body = "%PDF-1.4\n"
  const offsets = objects.map((value, index) => { const at = body.length; body += `${index + 1} 0 obj\n${value}\nendobj\n`; return at })
  const xref = body.length
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return new Uint8Array(Buffer.from(body, "latin1"))
}

test("a PDF reads as its words on the machine itself, page by page, whatever model stands behind it", async () => {
  const bytes = pdfDocument(["Quarterly results", "Revenue grew twelve percent."])
  assert.equal(isPdf(bytes), true)
  const document = await pdfText(bytes)
  assert.ok(document !== undefined)
  assert.equal(document.pages, 1)
  assert.equal(document.truncated, false)
  assert.match(document.text, /^--- page 1 of 1 ---\n/)
  assert.match(document.text, /Quarterly results/)
  assert.match(document.text, /Revenue grew twelve percent\./)
})

test("the reader's bound cuts the text and says so; what is not a document reads as nothing", async () => {
  const bytes = pdfDocument(["A line of words that goes on for a while"])
  const cut = await pdfText(bytes, 30)
  assert.ok(cut !== undefined && cut.truncated && cut.text.length <= 30)
  assert.equal(isPdf(new TextEncoder().encode("plain words")), false)
  assert.equal(await pdfText(new TextEncoder().encode("plain words")), undefined)
  assert.equal(await pdfText(new TextEncoder().encode("%PDF-1.4 but nothing of a document follows")), undefined, "a malformed document is not an error the model must reason about")
})
