export interface Embedder {
  readonly id: string
  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]>
  embedBatches?(texts: readonly string[], receive: (offset: number, vectors: readonly Float32Array[]) => void, signal?: AbortSignal): Promise<void>
}

export class EmbedderFault extends Error {
  readonly retryable: boolean

  constructor(message: string, retryable: boolean) {
    super(message)
    this.retryable = retryable
  }
}

