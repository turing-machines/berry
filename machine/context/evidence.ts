import { address, encode, type Json } from '../memory/value.ts'
import { readContent, isMediaPart, type MediaPart } from '../ports/content.ts'
import { validateBase64 } from '../../utils/base64.ts'

export function mediaEvidence(part: MediaPart): string {
  return JSON.stringify({recorded_media: {identity: address(part), mediaType: part.mediaType,
    ...(part.filename ? {filename: part.filename} : {}),
    ...('file' in part ? {file: part.file, bytes: part.bytes} : 'raw' in part ? {bytes: part.raw.length * 3 / 4 - (part.raw.endsWith('==') ? 2 : part.raw.endsWith('=') ? 1 : 0)} : {url: part.url})},
  notice: 'Original media is retained in the execution history. This descriptor is not a recognition result. Identity, MIME type, size and filename describe the retained artifact; they do not establish what its pixels, audio or document contents show. Obtain an actual supported media observation before making a claim about those contents.'})
}

// A text observation is not a binary decoder. Preserve the surrounding text,
// failure/status fields and an identity for opaque encoded runs. This projection
// is only for observations whose exact originals are already retained in History;
// never rewrite authored sources, accepted invocation arguments or native model media.
// An inspector may describe copies of those arguments as retained observations.
export function textEvidence(value: Json): Json {
  let content: ReturnType<typeof readContent>
  try { content = readContent(value) }
  catch { /* Ordinary retained application data may also have a field named parts. */ }
  if (content) return {parts: content.parts.map(part => 'text' in part ? {text: describeEvidenceText(part.text)}
    : 'data' in part ? {text: describeEvidenceText(encode(part.data))} : {text: mediaEvidence(part)})}
  // A native media part may be nested in application input rather than in a
  // model content envelope. Recognize it through the same content validator.
  if (value && typeof value === 'object' && !Array.isArray(value) && 'mediaType' in value) {
    try {
      const part = readContent({parts: [value]})!.parts[0]!
      if (isMediaPart(part)) return {text: mediaEvidence(part)}
    } catch { /* Malformed media remains diagnostic evidence, not a valid part. */ }
  }
  if (typeof value === 'string') return describeEvidenceText(value)
  if (Array.isArray(value)) return value.map(textEvidence)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, textEvidence(item)]))
  return value
}

// One recognizer for encoded bytes inside text: a long run of the base64
// alphabet mixing the classes that ordinary words, identifiers and hex lack.
const encodedRun = /[A-Za-z0-9+/]{8192,}={0,2}/g
const encodedRunShape = (run: string) => /[+/]/.test(run) && /[0-9]/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run)
export function encodedRuns(text: string): readonly string[] {
  return (text.match(encodedRun) ?? []).filter(encodedRunShape)
}

export function describeEvidenceText(text: string): string {
  // Explicit encoding carries its meaning independently of size. In particular,
  // small repeated thumbnails must not fall through the long-run heuristic.
  text = text.replace(/\bdata:([^,\s"'<>\\]{0,1024});base64,([A-Za-z0-9+/]*={0,2})(?=$|[\s"'<>\\)\]}.,;])/gi, (url, _type: string, raw: string) => {
    try { validateBase64(raw) } catch { return url }
    return `[Encoded data URL observation: ${url.length} characters; content identity ${address(url)}. Exact text remains in this call's History record; not interpreted or verified as media. This descriptor preserves identity for later authorized inspection and cannot establish visual correctness or replace the original bytes when exact content matters.]`
  })
  return text.replace(encodedRun, run => {
    // Do not mistake long ordinary words, identifiers, or repeated letters for
    // encoded data. Even a matching run is described as encoding-shaped text;
    // it is never asserted to be a complete/valid image or recognition evidence.
    if (!encodedRunShape(run)) return run
    return `[Encoded-text observation: ${run.length} characters; content identity ${address(run)}; prefix ${run.slice(0, 24)}; suffix ${run.slice(-24)}. Exact text remains in this call's History record; not interpreted or verified as media. This descriptor preserves identity for later authorized inspection and cannot establish visual correctness or replace the original bytes when exact content matters.]`
  })
}
