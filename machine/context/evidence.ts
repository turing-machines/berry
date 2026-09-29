import { address, type Json } from '../memory/value.ts'
import { readContent } from '../ports/content.ts'

// A text observation is not a binary decoder. Preserve the surrounding text,
// failure/status fields and an identity for opaque encoded runs. This projection
// is only for observations whose exact originals are already retained in History;
// never apply it to authored sources, invocation arguments or native model media.
export function textEvidence(value: Json): Json {
  let content: ReturnType<typeof readContent>
  try { content = readContent(value) }
  catch { /* Ordinary retained application data may also have a field named parts. */ }
  if (content) return {parts: content.parts.map(part => 'text' in part ? {text: describeEvidenceText(part.text)} : {
    text: JSON.stringify({recorded_media: {mediaType: part.mediaType,
      ...(part.filename ? {filename: part.filename} : {}),
      ...('raw' in part ? {bytes: part.raw.length * 3 / 4 - (part.raw.endsWith('==') ? 2 : part.raw.endsWith('=') ? 1 : 0)} : {url: part.url})},
    notice: 'Original media is retained in the execution history. This descriptor is not a recognition result.'}),
  })}
  if (typeof value === 'string') return describeEvidenceText(value)
  if (Array.isArray(value)) return value.map(textEvidence)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, textEvidence(item)]))
  return value
}

export function describeEvidenceText(text: string): string {
  return text.replace(/[A-Za-z0-9+/]{8192,}={0,2}/g, run => {
    // Do not mistake long ordinary words, identifiers, or repeated letters for
    // encoded data. Even a matching run is described as encoding-shaped text;
    // it is never asserted to be a complete/valid image or recognition evidence.
    if (!/[+/]/.test(run) || !/[0-9]/.test(run) || !/[a-z]/.test(run) || !/[A-Z]/.test(run)) return run
    return `[Encoded-text observation: ${run.length} characters; content identity ${address(run)}; prefix ${run.slice(0, 24)}; suffix ${run.slice(-24)}. Exact text remains in this call's History record; not interpreted or verified as media.]`
  })
}
