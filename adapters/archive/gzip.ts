import type {ArchiveReader, ArchiveMember, ArchiveChange, ArchiveAddition} from './contract.ts'

export class GzipArchive implements ArchiveReader {
  #bytes: Uint8Array | undefined
  #name: string
  constructor(bytes: Uint8Array, name: string) {
    this.#bytes = bytes
    this.#name = name
  }
  async *entries(): AsyncIterable<ArchiveMember> {
    // Gzip's trailer size is modulo 2^32 and untrusted. The decoded size is
    // unknown until the native codec validates the entire member and its CRC.
    yield {name: this.#name, kind: 'file', encrypted: false}
  }
  async read(_entry: ArchiveMember, output: WritableStream<Uint8Array>) {
    let offset = 0
    const bytes = this.#bytes!
    // Small compressed chunks also bound the native codec's pending output.
    // The shared output allowance stops expansion and cancels the pipeline.
    const input = new ReadableStream({pull(controller) {
      if (offset === bytes.length) {controller.close(); return}
      const end = Math.min(offset + 1024, bytes.length)
      controller.enqueue(bytes.subarray(offset, end)); offset = end
    }})
    await input.pipeThrough(new DecompressionStream('gzip')).pipeTo(output)
  }
  async write(_entries: readonly ArchiveMember[], changes: ReadonlyMap<number, ArchiveChange>, additions: readonly ArchiveAddition[],
    output: WritableStream<Uint8Array>) {
    const change = changes.get(0)
    if (additions.length || changes.size !== 1 || !change?.bytes || change.remove || change.name !== undefined)
      throw new Error('A compressed stream edit must replace its one member; its name comes from the outer filename.')
    await new ReadableStream<BufferSource>({start(controller) {controller.enqueue(new Uint8Array(change.bytes!)); controller.close()}})
      .pipeThrough(new CompressionStream('gzip')).pipeTo(output)
  }
  close() {this.#bytes = undefined}
}
