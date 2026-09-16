export interface Embedder {
  readonly id: string
  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]>
  embedBatches?(texts: readonly string[], receive: (offset: number, vectors: readonly Float32Array[]) => void, signal?: AbortSignal): Promise<void>
}

export class EmbedderFault extends Error {
  readonly retryable: boolean
  /** The service is not offered where this embedder asks: not a failure to wait out, a fact of the composition. */
  readonly absent: boolean

  constructor(message: string, retryable: boolean, absent = false) {
    super(message)
    this.retryable = retryable
    this.absent = absent
  }
}

