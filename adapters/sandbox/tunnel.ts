import {constants, performServerHandshake} from 'node:http2'
import {connect} from 'node:net'
import type {Duplex} from 'node:stream'
import {applicationSocket} from '../computer/application-socket.ts'

// Resolve the owner's endpoint inside its execution environment. A tunnel
// stream can dial only sandbox loopback or an allocated application socket.
export function serveTunnel(transport: Duplex) {
  const session = performServerHandshake(transport, {settings: {enablePush: false}})
  session.on('error', () => session.destroy())
  transport.once('end', () => session.destroy())
  session.on('stream', (stream, headers) => {
    const authority = headers[':authority'] ?? ''
    const application = /^app-([a-f0-9]{32})$/.exec(authority)
    const target = /^127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(authority)
    if (headers[':method'] !== 'CONNECT' || !(application || target && Number(target[1]) <= 65535)) {
      stream.on('error', () => {})
      stream.close(constants.NGHTTP2_REFUSED_STREAM)
      return
    }
    const socket = connect({...(application ? {path: applicationSocket(application[1]!)} : {host: '127.0.0.1', port: Number(target![1])}), allowHalfOpen: true})
    const timer = setTimeout(() => socket.destroy(new Error('Port connection deadline')), 30000)
    socket.once('connect', () => {
      clearTimeout(timer)
      if (stream.destroyed) {socket.destroy(); return}
      stream.respond({':status': 200})
      stream.pipe(socket); socket.pipe(stream)
    })
    socket.on('error', () => {if (!stream.destroyed) stream.close(constants.NGHTTP2_CONNECT_ERROR)})
    socket.once('close', () => clearTimeout(timer))
    stream.on('error', () => socket.destroy())
    stream.once('close', () => socket.destroy())
  })
  return session
}
