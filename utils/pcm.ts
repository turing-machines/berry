const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

// Borrow aligned native PCM storage. Only byte order/alignment conversion needs
// new storage; callers retain ownership until synchronous consumption or transfer.
export function pcmSamples(bytes: Uint8Array): Int16Array {
  if (bytes.byteLength % 2) throw new Error('Invalid PCM byte length')
  if (littleEndian && bytes.byteOffset % 2 === 0) return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
  const samples = new Int16Array(bytes.byteLength / 2), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true)
  return samples
}

export function pcmBytes(samples: Int16Array): Uint8Array {
  if (littleEndian) return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  const bytes = new Uint8Array(samples.byteLength), view = new DataView(bytes.buffer)
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i]!, true)
  return bytes
}
