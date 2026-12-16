import {rename} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'

export class FileBusy extends Error {}

// Windows readers and scanners can temporarily refuse replacement. Retry the
// same staged bytes, never an external operation that produced them. A caller's
// version/boundary check must run again after every wait before publication.
export async function replaceFile(from: string, to: string, signal?: AbortSignal, before?: () => Promise<void>): Promise<void> {
  for (let delay = 5; ; delay *= 2) {
    signal?.throwIfAborted()
    await before?.()
    signal?.throwIfAborted()
    try {await rename(from, to); return}
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error
      if (delay > 640) throw new FileBusy(`File replacement is still blocked (${code}) by another process or file permissions`, {cause: error})
      try {await wait(delay, undefined, {signal})}
      catch (error) {signal?.throwIfAborted(); throw error}
    }
  }
}
