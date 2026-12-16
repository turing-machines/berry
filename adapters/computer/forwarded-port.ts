// Closing a port releases its listener and owned streams. Remote forwarding may also end at the peer.
export type ForwardedPort = Readonly<{port: number; done?: Promise<void>; close(): Promise<void>}>
export const portForwardingInterface = Object.freeze({name: 'berry.port-forwarding', version: 1})

export interface PortForwarding {
  forwardPort(port: number, signal: AbortSignal): Promise<ForwardedPort>
  reversePort(port: number, signal: AbortSignal): Promise<ForwardedPort>
}
