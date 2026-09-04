const encoder = new TextEncoder()

export const EXECUTOR_NAME_PATTERN = "^[A-Za-z0-9_-]{1,64}$"
const EXECUTOR_NAME = new RegExp(EXECUTOR_NAME_PATTERN)

/** Canonical identity of one externally connected frame executor. */
export const executorData = (name: string): Uint8Array => {
  if (!EXECUTOR_NAME.test(name)) throw new Error(`invalid executor name: ${name}`)
  return encoder.encode(name)
}
