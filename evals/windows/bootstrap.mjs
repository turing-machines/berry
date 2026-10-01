import {pathToFileURL} from 'node:url'
import {readFileSync} from 'node:fs'
import {createRequire, registerHooks} from 'node:module'
// A WSL snapshot's Unix node_modules symlink is not traversable by Windows.
// Resolve only package imports against the recorded, read-only dependency root.
const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const dependencies = createRequire(config.dependencies)
registerHooks({resolve(specifier, context, next) {
  try {return next(specifier, context)} catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || specifier.startsWith('.') || specifier.startsWith('/') || specifier.includes(':')) throw error
    return next(pathToFileURL(dependencies.resolve(specifier)).href, context)
  }
}})
await import('./bridge.ts')
