import type { UIStorage } from '../ui-outbox.ts'

// Native HTML embedding is not delivered; do not promise a bridge/outbox there.
export const uiStorage: UIStorage = {
  async change() { throw new Error('Interactive HTML is available in desktop and web clients') },
}
