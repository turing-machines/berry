import type { UIStorage } from '../ui-outbox.ts'

// Web Locks serialize the read/modify/write across tabs, not just React views.
// Storage/quota/private-mode failures propagate before any action is dispatched.
export const uiStorage: UIStorage = {
  async change(key, update) {
    if (!navigator.locks) throw new Error('This browser cannot safely retain UI actions')
    const name = `berry:ui-outbox:${key}`
    return navigator.locks.request(name, () => {
      const old = localStorage.getItem(name), next = update(old)
      if (old !== next) localStorage.setItem(name, next)
      return next
    })
  },
}
