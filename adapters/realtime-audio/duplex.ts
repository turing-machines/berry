// An admitted, ephemeral byte channel. Its host owns authentication and lifetime;
// the Resource owns the protocol. It grants no runtime authority by itself.
export interface Duplex {
  readonly signal: AbortSignal
  send(value: string | Uint8Array): void
  receive(signal: AbortSignal): Promise<string | Uint8Array>
  // A normal close finishes the transport handshake. Failure aborts outstanding bytes.
  close(error?: Error): void
}
