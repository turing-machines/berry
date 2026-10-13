import {registerHooks} from 'node:module'

registerHooks({resolve(specifier, context, next) {
  const resolved = next(specifier, context)
  if (/\/components\/computer\/(?:resource|owner)\.ts$/.test(resolved.url))
    throw new Error('Execution graph was requested')
  return resolved
}})
await import('../../components/computer/host-worker.ts')
