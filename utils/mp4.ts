// ISO/IEC 14496-12 boxes are size, type and payload; size 1 carries a 64-bit
// size and size 0 extends to the end of the enclosing range.
type Box = Readonly<{type: string; start: number; header: number; end: number}>

function boxes(data: Uint8Array, start: number, end: number): Box[] | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength), found: Box[] = []
  for (let offset = start; offset < end;) {
    if (end - offset < 8) return undefined
    let size = view.getUint32(offset), header = 8
    if (size === 1) {
      if (end - offset < 16) return undefined
      size = Number(view.getBigUint64(offset + 8)); header = 16
    } else if (size === 0) size = end - offset
    if (size < header || offset + size > end) return undefined
    found.push({type: String.fromCharCode(...data.subarray(offset + 4, offset + 8)), start: offset, header, end: offset + size})
    offset += size
  }
  return found
}

// Containers on the path to the chunk offset tables of every track.
const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])

// Chunk offsets are absolute file positions. Moving moov to `from` shifts every
// chunk stored between `from` and moov's old place by moov's size; positions
// after moov do not move. Refuse what cannot be shifted exactly.
function shiftChunks(moov: Uint8Array, from: number, to: number): boolean {
  const delta = moov.length
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength)
  const visit = (start: number, end: number): boolean => {
    const children = boxes(moov, start, end)
    if (!children) return false
    for (const box of children) {
      const body = box.start + box.header
      if (containers.has(box.type)) {if (!visit(body, box.end)) return false; continue}
      // Sample auxiliary offsets and item locations also hold file positions.
      if (box.type === 'saio') return false
      if (box.type === 'meta') {
        const items = boxes(moov, body + 4, box.end)
        if (!items || items.some(item => item.type === 'iloc')) return false
        continue
      }
      if (box.type !== 'stco' && box.type !== 'co64') continue
      const wide = box.type === 'co64', count = view.getUint32(body + 4)
      if (body + 8 + count * (wide ? 8 : 4) > box.end) return false
      for (let index = 0; index < count; index++) {
        const at = body + 8 + index * (wide ? 8 : 4)
        const offset = wide ? Number(view.getBigUint64(at)) : view.getUint32(at)
        if (offset < from || offset >= to) continue
        if (wide) view.setBigUint64(at, BigInt(offset + delta))
        else if (offset + delta > 0xffffffff) return false
        else view.setUint32(at, offset + delta)
      }
    }
    return true
  }
  return visit(0, moov.length)
}

/** The same MP4 with its index (moov) ahead of its media data, so a browser
 * plays it while it downloads instead of fetching the end first and cancelling
 * its first request. Streams and samples are unchanged. Anything else, already
 * fast-start or not safely rearrangeable, is returned as it is. */
export function fastStart(data: Uint8Array): Uint8Array {
  const top = boxes(data, 0, data.length)
  const moov = top?.findIndex(box => box.type === 'moov') ?? -1, mdat = top?.findIndex(box => box.type === 'mdat') ?? -1
  if (!top || top[0]?.type !== 'ftyp' || moov < 0 || mdat < 0 || moov < mdat || top.some(box => box.type === 'moof')) return data
  const index = top[moov]!, insert = top[1]!.start
  const moved = data.slice(index.start, index.end)
  if (!shiftChunks(moved, insert, index.start)) return data
  const result = new Uint8Array(data.length)
  result.set(data.subarray(0, insert), 0)
  result.set(moved, insert)
  result.set(data.subarray(insert, index.start), insert + moved.length)
  result.set(data.subarray(index.end), index.start + moved.length)
  return result
}
