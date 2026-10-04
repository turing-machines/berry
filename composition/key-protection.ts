import {randomUUID} from 'node:crypto'
import type {SecretKeyProtection} from '../machine/secrets.ts'

// The parent desktop owns OS protection. This private IPC carries only wrapping
// requests and responses; no key material is written to State or diagnostics.
export class DesktopKeyProtection implements SecretKeyProtection {
  readonly id = 'electron-safe-storage-v1'
  seal(key: Uint8Array): Promise<Uint8Array> {return this.#request('seal', key)}
  open(sealed: Uint8Array): Promise<Uint8Array> {return this.#request('open', sealed)}
  async #request(operation: 'seal' | 'open', value: Uint8Array): Promise<Uint8Array> {
    if (!process.connected || !process.send) throw new Error('Desktop key protection is unavailable')
    if (value.byteLength > 65536) throw new Error('Key protection input exceeds its allowance')
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const finish = (error?: Error, value?: Uint8Array) => {clearTimeout(timer); process.off('message', receive); process.off('disconnect', disconnected); error ? reject(error) : resolve(value!)}
      const receive = (message: unknown) => {
        const result = message as {type?: string; id?: string; value?: string}
        if (result?.type !== 'key-protection-result' || result.id !== id) return
        if (typeof result.value !== 'string' || result.value.length > 131072) finish(new Error('OS key protection is unavailable'))
        else finish(undefined, Buffer.from(result.value, 'base64'))
      }
      const disconnected = () => finish(new Error('Desktop key protection disconnected'))
      const timer = setTimeout(() => finish(new Error('OS key protection response was not observed')), 10000)
      process.on('message', receive); process.once('disconnect', disconnected)
      process.send!({type: 'key-protection', id, operation, value: Buffer.from(value).toString('base64')}, error => {if (error) finish(new Error('OS key protection request was not delivered'))})
    })
  }
}
