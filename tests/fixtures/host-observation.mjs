import {registerHooks} from 'node:module'

registerHooks({resolve(specifier, context, next) {
  const resolved = next(specifier, context)
  if (/\/adapters\/(?:computer\/(?:resource|owner)|workspace\/workspace)\.ts$/.test(resolved.url))
    throw new Error('Execution graph was requested')
  return resolved
}})
await import('../../adapters/computer/host-worker.ts')
