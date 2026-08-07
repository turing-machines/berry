import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

/**
 * The platform halves. Every `node:` import in this miniature lives HERE
 * and nowhere else — that single fact is what the pattern buys, and it is
 * mechanically checkable (see core.test.js).
 *
 * Note that each port has two adapters. One implementation is a wrapper;
 * two is a seam. If you cannot name a plausible second adapter, the port
 * is speculative.
 */

/** @returns {import('./ports.js').Clock} */
export const systemClock = () => ({ now: () => Date.now() })

/** A clock the tests own — determinism starts by making time a dependency. */
export const fakeClock = (start = 0, step = 1000) => {
  let t = start
  return { now: () => (t += step) }
}

/** @returns {import('./ports.js').BlobStore} */
export const memoryBlobs = () => {
  const store = new Map()
  return {
    save(bytes) {
      const blob = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
      store.set(blob, bytes)
      return { blob, size: bytes.length }
    },
    load: (blob) => store.get(blob),
  }
}

/** @returns {import('./ports.js').Peripheral} */
export const memoryPeripheral = (files = {}) => ({
  async load(from) {
    if (!(from in files)) throw new Error(`no such address: ${from}`)
    return { data: files[from], media: 'text/plain' }
  },
  async store(to, data) {
    files[to] = data
    return data.length
  },
})

/** @returns {import('./ports.js').Peripheral} */
export const fsPeripheral = (root = '.') => ({
  async load(from) {
    return { data: await readFile(`${root}/${from}`, 'utf8'), media: 'text/plain' }
  },
  async store(to, data) {
    await writeFile(`${root}/${to}`, data)
    return data.length
  },
})

/** @returns {import('./ports.js').Model} */
export const scriptedModel = (replies) => {
  let i = 0
  return {
    async step() {
      const r = replies[i++]
      if (!r) throw new Error('script exhausted')
      return typeof r === 'string' ? { text: r, calls: [] } : r
    },
  }
}
