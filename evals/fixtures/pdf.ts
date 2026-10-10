// A real one-page PDF with an independently known visible marker. Padding keeps
// the same document valid while exercising the client's streamed-file path.
export function pdfFixture(marker: string, padding = 0): Buffer {
  if (!/^[a-zA-Z0-9-]+$/.test(marker) || padding < 0 || padding > 100 * 1048576) throw new Error('Invalid PDF fixture')
  let text = '%PDF-1.4\n' + (padding ? '%' + ' '.repeat(padding) + '\n' : '')
  const stream = `BT /F1 18 Tf 40 720 Td (${marker}) Tj ET\n`
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}endstream`]
  const offsets = [0]
  for (const [index, object] of objects.entries()) {offsets.push(text.length); text += `${index + 1} 0 obj\n${object}\nendobj\n`}
  const xref = text.length
  text += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  return Buffer.from(text + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
}
