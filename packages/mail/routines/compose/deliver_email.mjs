import {invoke, latestSubmission} from './invoke.mjs'

// Only the retained-file owner can authorize and read the card's attachments.
/**
 * Submit one reviewed letter with the original mailbox revision and retained attachments.
 * @param {{mailbox: string, revision: string, to: string[], cc?: string[], subject: string, text: string, attachments?: {file: {$ref: string}, bytes: number, mediaType: string, filename: string, metadata?: object}[]}} input
 * @returns {object}
 */
export async function deliver_email(input, ctx) {
  if (input.to.length < 1 || input.to.length > 20) throw new RangeError("Invalid to")
  if (input.cc !== undefined && (input.cc.length > 20)) throw new RangeError("Invalid cc")
  if (input.attachments !== undefined && (input.attachments.length > 20 || input.attachments.some(item => !Number.isInteger(item.bytes) || item.bytes < 0))) throw new RangeError("Invalid attachments")
  const files = []
  for (const part of input.attachments ?? []) {
    if (!part.bytes) throw new Error('An email attachment must contain data')
    const data = new Uint8Array(part.bytes)
    for (let offset = 0; offset < part.bytes;) {
      const length = Math.min(1048576, part.bytes - offset)
      const page = await invoke(ctx.call('files_read', {file: part.file, encoding: 'base64', offset, length}))
      if (page.bytes !== part.bytes || page.mediaType !== part.mediaType || page.filename !== part.filename
        || page.range.offset !== offset || page.range.bytes !== length || typeof page.data !== 'string')
        throw new Error('The attachment differs from the reviewed file')
      const bytes = Uint8Array.fromBase64(page.data)
      if (bytes.length !== length || bytes.toBase64() !== page.data) throw new Error('Incomplete attachment')
      data.set(bytes, offset)
      offset += length
    }
    files.push({filename: part.filename, mediaType: part.mediaType, raw: data.toBase64()})
  }
  const {attachments: _, ...letter} = input
  return {resume: sent, state: null, wait: {operation: 'call', binding: 'mail_send',
    input: {...letter, ...(files.length && {attachments: files})}}}
}

export async function sent(step, ctx) {
  const {status, value} = step.outcome
  // A lost reply leaves the original Call observable. A card must never invite
  // a new attempt to discover whether that original letter was sent.
  const receipt = status === 'completed' ? value : {...value, status}
  // Conversation State selects the most recent submission. History retains
  // every original outcome. The projection stores no body or attachment bytes.
  // A concurrent submission may have advanced the selection. Its version
  // wins. An unavailable projection cannot reverse the acknowledgment.
  const previous = await latestSubmission(ctx).catch(() => null)
  if (previous) await (await ctx.call('state_write', {key: previous.key, version: previous.version,
    value: {subject: step.input.subject, to: step.input.to, cc: step.input.cc ?? [], submission: receipt, deliveryEvidence: null}})).wait()
  return receipt
}
