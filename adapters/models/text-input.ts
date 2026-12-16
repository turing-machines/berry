import {encode, type Value} from '../../runtime/memory/value.ts'
import {encodedRuns} from '../../utils/base64.ts'
import {MediaType} from '../../utils/media-type.ts'
import {MediaRepresentationError} from './media-representation-error.ts'

// A textual file is its text. Model APIs take text, not arbitrary file types,
// so a person's .txt, .md or .json attachment reaches the model as its UTF-8
// text instead of being refused. Other charsets and URLs stay files.
export function fileText(part: Readonly<{mediaType: string; raw?: string; url?: string; filename?: string}>): string | undefined {
  const mime = new MediaType(part.mediaType), charset = mime.parameters.charset?.toLowerCase()
  if (!mime.textual || mime.type === 'image' || part.raw === undefined || Object.keys(mime.parameters).some(name => name !== 'charset')
    || charset !== undefined && charset !== 'utf-8') return undefined
  try {return new TextDecoder('utf-8', {fatal: true}).decode(Buffer.from(part.raw, 'base64'))}
  catch {throw new MediaRepresentationError(`${part.filename ?? 'The attached file'} is declared ${mime.essence} but is not valid UTF-8 text`)}
}

// Encoded bytes are not text to a model. A calorie estimator that received a
// photo as a base64 string spent 65,536 output tokens and minutes guessing at
// it and never saw the picture; refuse at once with the native media form.
export function refuseEncodedText(texts: Iterable<readonly [string, string]>): void {
  for (const [path, text] of texts) {
    const run = encodedRuns(text)[0]
    if (run) throw new MediaRepresentationError(`Routine input at ${path} carries ${run.length} characters of base64-encoded data as text. A model reads it as letters, never as the file it encodes. Pass an image as {parts:[{text:"..."},{mediaType:"image/jpeg",raw:"<base64>"}]} to a routine whose model selects input_modalities [text, image], and keep other encoded bytes out of model input.`)
  }
}

export function* textLeaves(value: Value, path: string): Generator<readonly [string, string]> {
  if (typeof value === 'string') yield [path, value]
  else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value))
    yield* textLeaves(child, `${path}[${encode(Array.isArray(value) ? Number(key) : key)}]`)
}
