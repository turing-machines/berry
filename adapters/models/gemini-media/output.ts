import {isObject} from '../../../utils/object.ts'
import {validateBase64} from '../../../utils/base64.ts'
import type {InvocationContext} from '../../../runtime/control/executor.ts'
import type {Outcome} from '../../../runtime/control/outcome.ts'
import type {MediaKind} from './catalog.ts'

const extensions = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['audio/mpeg', 'mp3'], ['audio/mp3', 'mp3'], ['audio/wav', 'wav'], ['video/mp4', 'mp4']])

// Replace the inline payload before retaining the original receipt. MIME type,
// extension and retained content all describe the same provider output.
export async function mediaOutput(kind: MediaKind, model: string, operationId: string, receipt: Record<string, unknown>, ctx: InvocationContext): Promise<Outcome> {
  const files = []
  const parts: {content: Record<string, unknown>; mime: unknown; deliver: boolean}[] = []
  if (kind === 'image' && Array.isArray(receipt.candidates)) {
    for (const row of receipt.candidates) {
      if (!isObject(row) || !isObject(row.content) || !Array.isArray(row.content.parts)) continue
      for (const part of row.content.parts) if (isObject(part) && isObject(part.inlineData))
        parts.push({content: part.inlineData, mime: part.inlineData.mimeType, deliver: row.finishReason === 'STOP' && part.thought !== true})
    }
  } else if (Array.isArray(receipt.steps)) {
    for (const step of receipt.steps) {
      if (!isObject(step) || step.type !== 'model_output' || !Array.isArray(step.content)) continue
      for (const part of step.content) if (isObject(part) && part.type === (kind === 'clip' ? 'video' : 'audio'))
        parts.push({content: part, mime: part.mime_type, deliver: receipt.status === 'completed'})
    }
  }
  for (const {content, mime, deliver} of parts) {
    if (typeof mime !== 'string' || !mime.startsWith((kind === 'clip' ? 'video' : kind === 'music' ? 'audio' : 'image') + '/') || !extensions.has(mime)
      || typeof content.data !== 'string' || !content.data.length || content.data.length > 48 * 1024 * 1024) throw new Error('Invalid Gemini media payload')
    validateBase64(content.data, 'Gemini output')
    const bytes = Buffer.from(content.data, 'base64')
    const file = await ctx.content.retain((async function* () {yield bytes})(), {mediaType: mime, filename: kind + '.' + extensions.get(mime), bytes: bytes.length}, ctx.signal)
    if (deliver) files.push(file)
    delete content.data
    content.file = file.file
  }
  // Signed provider metadata can exceed the runtime's structured value limit.
  // Its bytes are evidence, just like the generated asset. Keep them intact.
  const json = Buffer.from(JSON.stringify(receipt))
  const evidence = await ctx.content.retain((async function* () {yield json})(),
    {filename: 'gemini-receipt.json', mediaType: 'application/json', bytes: json.length}, ctx.signal)
  const complete = files.length === 1
  return {status: complete ? 'completed' : 'failed', value: {operationId, model, files, receipt: evidence}}
}
