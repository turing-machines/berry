/**
 * The waist. Every sentence the core needs to say to the outside world,
 * and not one word about how it is said. In plain JS the contract lives as
 * JSDoc typedefs — checkable by `tsc --checkJs` or by an editor, and
 * erased at runtime, which is the point: a port is a promise between
 * modules, never an object that exists.
 *
 * A port earns its place when it names a CONVERSATION the core must have.
 * A port named after a library is a wrapper wearing a pattern's clothes.
 */

/**
 * @typedef {object} Clock
 * @property {() => number} now Milliseconds. The core never calls Date.now().
 */

/**
 * @typedef {object} BlobStore
 * @property {(bytes: string) => { blob: string, size: number }} save Content-addressed.
 * @property {(blob: string) => string | undefined} load
 */

/**
 * @typedef {object} Peripheral
 * @property {(from: string) => Promise<{ data: string, media?: string }>} load
 * @property {(to: string, data: string) => Promise<number>} store Returns bytes written.
 */

/**
 * @typedef {object} Model
 * @property {(ctx: { system: string, messages: object[] }) => Promise<{ text: string, calls: object[] }>} step
 */

/**
 * @typedef {object} Deps
 * @property {Clock} clock
 * @property {BlobStore} blobs
 * @property {Peripheral} peripheral
 * @property {Model} model
 */

/**
 * The port contract, stated once as data so a witness can check that an
 * adapter answers the whole conversation and not most of it. This is the
 * cheap JS stand-in for an interface — and unlike a comment, it fails.
 */
export const PORTS = {
  clock: ['now'],
  blobs: ['save', 'load'],
  peripheral: ['load', 'store'],
  model: ['step'],
}

/** @param {Partial<Deps>} deps */
export const checkPorts = (deps) => {
  const missing = []
  for (const [port, methods] of Object.entries(PORTS))
    for (const m of methods) if (typeof deps?.[port]?.[m] !== 'function') missing.push(`${port}.${m}`)
  if (missing.length) throw new Error(`unwired ports: ${missing.join(', ')}`)
  return deps
}
