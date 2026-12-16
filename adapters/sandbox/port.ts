import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {createServer, type Socket} from 'node:net'
import {finished} from 'node:stream/promises'

/** The remote end of a reverse forward. The Computer accepts connections;
 * its existing private transport pairs each one to the host exactly once.
 * Control messages carry tokens only. Native streams own bytes/backpressure. */
export class ReversePort {
  readonly #pending = new Map<string, {socket: Socket; timer: ReturnType<typeof setTimeout>}>()
  readonly #connections = new Set<Socket>()
  readonly #transfers = new Set<Promise<void>>()
  readonly #ended = Promise.withResolvers<void>()
  readonly #incoming
  readonly #pairing
  #opening: Promise<void> | undefined
  #closing: Promise<void> | undefined
  get done(): Promise<void> {return this.#ended.promise}
  constructor(accepted: (token: string) => void) {
    this.#incoming = createServer({allowHalfOpen: true, pauseOnConnect: true}, socket => {
      this.#track(socket)
      const token = randomUUID(), timer = setTimeout(() => socket.destroy(), 30000)
      this.#pending.set(token, {socket, timer})
      socket.once('close', () => {clearTimeout(timer); this.#pending.delete(token)})
      // Pairing removes this bound; an established stream lives with its
      // caller and the original worker, not an arbitrary transfer deadline.
      try {accepted(token)} catch {socket.destroy()}
    })
    this.#pairing = createServer({allowHalfOpen: true}, socket => {
      this.#track(socket)
      const timer = setTimeout(() => socket.destroy(), 30000)
      socket.once('close', () => clearTimeout(timer))
      let header = ''
      const data = (chunk: Buffer) => {
        const end = chunk.indexOf(10), size = end < 0 ? chunk.length : end
        if (header.length + size > 36) {socket.destroy(); return}
        header += chunk.subarray(0, size).toString('latin1')
        if (end < 0) return
        socket.pause(); socket.off('data', data); clearTimeout(timer)
        const pending = this.#pending.get(header), peer = pending?.socket
        if (!pending || !peer || peer.destroyed) {socket.destroy(); return}
        this.#pending.delete(header); clearTimeout(pending.timer)
        // A token and application payload can share a TCP packet.
        if (end + 1 < chunk.length) socket.unshift(chunk.subarray(end + 1))
        const transfer = (async () => {
          try {
            const streams = [finished(socket, {cleanup: true}), finished(peer, {cleanup: true})]
            socket.pipe(peer); peer.pipe(socket)
            await Promise.all(streams)
          } finally {socket.destroy(); peer.destroy()}
        })().catch(() => {}).finally(() => this.#transfers.delete(transfer))
        this.#transfers.add(transfer)
      }
      socket.on('data', data)
    })
    for (const server of [this.#incoming, this.#pairing]) server.on('error', () => {void this.close()})
  }
  #track(socket: Socket): void {
    this.#connections.add(socket)
    socket.once('close', () => this.#connections.delete(socket))
    socket.on('error', () => socket.destroy())
    if (this.#closing) socket.destroy()
  }
  async open(): Promise<Readonly<{port: number; pairing: number}>> {
    if (this.#closing || this.#opening) throw new Error('Reverse port is closed or already used')
    try {
      this.#opening = Promise.allSettled([this.#incoming, this.#pairing].map(async server => {
        const listening = once(server, 'listening')
        server.listen(0, '127.0.0.1')
        await listening
      })).then(results => {for (const result of results) if (result.status === 'rejected') throw result.reason})
      await this.#opening
      if (this.#closing) throw new Error('Reverse port is closed')
      return {port: (this.#incoming.address() as {port: number}).port, pairing: (this.#pairing.address() as {port: number}).port}
    } catch (error) {await this.close(); throw error}
  }
  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      await this.#opening?.catch(() => {})
      for (const socket of this.#connections) socket.destroy()
      await Promise.all([...[this.#incoming, this.#pairing].map(server => new Promise<void>(resolve => server.close(() => resolve()))),
        ...this.#transfers])
      this.#pending.clear()
      this.#ended.resolve()
    })
  }
}
