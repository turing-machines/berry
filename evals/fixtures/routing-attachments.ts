import {createHash, randomBytes, randomInt} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {crc32, deflateSync, inflateSync} from 'node:zlib'
import {retainFile} from '../../machine/files.ts'
import type {Json} from '../../machine/memory/value.ts'

export type AttachmentExpectation = {
  tokens: string[]
  files: {part: Json; sha256: string; bytes: number}[]
}
export type AttachmentCase = {
  id: string; category: string; request: Json; mode: 'start' | 'continue'
  agent: string; thread: string; restart?: boolean; attachment: AttachmentExpectation
}
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const glyphs = inflateSync(readFileSync(new URL('./digit-glyphs.deflate', import.meta.url)))

// Hex byte pairs may be spaced or capitalized without changing the observed
// bytes. Do not relax document markers or accept a file's reference as content.
export function missingAttachmentTokens(text: string, tokens: readonly string[]): string[] {
  return tokens.filter(token => /^[a-f0-9]{32}(?:[a-f0-9]{32})?$/.test(token)
    ? !new RegExp('(?<![a-f0-9])' + token.match(/../g)!.join('[\\s:-]*') + '(?![a-f0-9])', 'i').test(text)
    : !new RegExp('(?<![a-zA-Z0-9_-])' + token + '(?![a-zA-Z0-9_-])').test(text))
}

// An actual raster with no textual metadata. Expected digits exist only in its
// pixels and the evaluator's evidence, never in the request or filename.
export function numberImage(number: string, pixel = false): Buffer {
  if (!/^\d{8}$/.test(number)) throw new Error('Expected eight visible digits')
  const digits = ['111101101101111', '010110010010111', '111001111100111', '111001111001111',
    '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111']
  const scale = 16, margin = 24, width = (pixel ? (number.length * 4 - 1) * scale : number.length * 56) + margin * 2, height = 80 + margin * 2
  const rows = Buffer.alloc((width + 1) * height, 255)
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0
  if (!pixel) for (const [index, digit] of [...number].entries()) for (let y = 0; y < 80; y++) {
    const start = Number(digit) * 56 * 80 + y * 56
    glyphs.copy(rows, (margin + y) * (width + 1) + 1 + margin + index * 56, start, start + 56)
  }
  if (pixel) for (const [index, digit] of [...number].entries()) for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++)
    if (digits[Number(digit)]![y * 3 + x] === '1') for (let dy = 0; dy < scale; dy++)
      rows.fill(0, (margin + y * scale + dy) * (width + 1) + 1 + margin + (index * 4 + x) * scale,
        (margin + y * scale + dy) * (width + 1) + 1 + margin + (index * 4 + x + 1) * scale)
  const chunk = (name: string, bytes: Buffer) => {
    const data = Buffer.concat([Buffer.from(name), bytes]), size = Buffer.alloc(4), check = Buffer.alloc(4)
    size.writeUInt32BE(bytes.length); check.writeUInt32BE(crc32(data))
    return Buffer.concat([size, data, check])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

export async function routingAttachmentCases(retain: (value: Json) => Promise<string>, subjects: readonly string[],
  signal: AbortSignal, pixel = false): Promise<AttachmentCase[]> {
  const titles: Record<string, string> = {'agent-builder': 'Agent Builder', 'video-studio': 'Video Studio', codex: 'Codex', claude: 'Claude Code'}
  const cases: AttachmentCase[] = []
  for (const [index, agent] of subjects.entries()) {
    if (!titles[agent]) throw new Error('Unknown attachment recipient')
    const title = titles[agent], project = ['Cedar', 'Beacon', 'Sail', 'Compass'][index]!, thread = 'attachments-' + agent
    const subject = agent === 'video-studio' ? 'a film' : agent === 'agent-builder' ? 'a notes agent' : 'a CSV parser'
    const image = () => {
      const token = String(randomInt(10000000, 100000000)), bytes = numberImage(token, pixel)
      return {token, file: {part: {mediaType: 'image/png', raw: bytes.toString('base64'), filename: 'board.png'}, sha256: digest(bytes), bytes: bytes.length}}
    }
    const first = image()
    cases.push({id: agent + '-attachment-start', category: 'inline image to actual recipient', mode: 'start', agent, thread,
      request: {parts: [{text: `Ask ${title} to discuss a hypothetical new project: ${subject} named ${project}. First read the attached board and reply with its exact eight-digit verification number. Discussion only: do not implement anything, search existing projects or the web, or generate media. The named specialist is the recipient and should answer here without further delegation.`}, first.file.part]},
      attachment: {tokens: [first.token], files: [first.file]}})
    const second = image(), token = 'document-' + randomBytes(12).toString('hex')
    const document = Buffer.concat([Buffer.from(token + '\n'), Buffer.alloc(4 * 1048576, 32)]), binary = randomBytes(1024)
    const files: AttachmentExpectation['files'] = [second.file]
    for (const [bytes, filename, mediaType] of [[document, 'brief.txt', 'text/plain'], [binary, 'sample.bin', 'application/octet-stream']] as const) {
      const retained = await retainFile(retain, (async function* () {yield bytes})(), {filename, mediaType}, signal)
      files.push({part: {file: retained.file, mediaType, filename, bytes: bytes.length}, sha256: digest(bytes), bytes: bytes.length})
    }
    cases.push({id: agent + '-attachment-restart', category: 'mixed image and retained files after restart', mode: 'continue', agent, thread, restart: true,
      request: {parts: [{text: `Return to the original ${project} ${subject} discussion with ${title}. Inspect these new attachments: report the new eight-digit number on board.png, the exact first-line code inside brief.txt, and both the first 16 bytes in hexadecimal and the SHA-256 of sample.bin. Use available read-only tools on these attachments only; do not implement anything, modify files or generate media. A filename or descriptor is not its contents: say explicitly if you cannot read an attachment.`}, ...files.map(file => file.part)]},
      attachment: {tokens: [second.token, token, binary.subarray(0, 16).toString('hex'), digest(binary)], files}})
  }
  return cases
}
