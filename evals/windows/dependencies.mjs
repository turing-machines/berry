import {pathToFileURL} from 'node:url'
import {readFileSync} from 'node:fs'
import {createRequire, registerHooks} from 'node:module'
// A WSL snapshot's Unix node_modules symlink is not traversable by Windows.
// Resolve only package imports against the recorded, read-only dependency root.
// The root travels in this module's own URL, so every child process and worker
// that keeps this preload resolves as its parent does.
const recorded = new URL(import.meta.url).searchParams.get('dependencies')
if (!recorded) throw new Error('The evaluation dependency preload names no dependency root')
const dependencyRoot = pathToFileURL(recorded).href
// This workspace package is captured with the subject. Resolve its own exports
// before installing hooks, instead of following the host's Unix package link or
// accidentally importing mutable code from outside the sealed snapshot.
const cloudManifest = new URL('../../cloud/client/package.json', import.meta.url)
const cloudRequire = createRequire(cloudManifest), cloud = JSON.parse(readFileSync(cloudManifest, 'utf8'))
const captured = new Map(Object.keys(cloud.exports).map(key => {
  const specifier = cloud.name + key.slice(1)
  return [specifier, pathToFileURL(cloudRequire.resolve(specifier)).href]
}))
registerHooks({resolve(specifier, context, next) {
  if (captured.has(specifier)) return next(captured.get(specifier), context)
  if (specifier === cloud.name || specifier.startsWith(cloud.name + '/')) {
    const error = new Error('The captured Cloud client does not export ' + specifier)
    error.code = 'ERR_PACKAGE_PATH_NOT_EXPORTED'
    throw error
  }
  try {return next(specifier, context)} catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || specifier.startsWith('.') || specifier.startsWith('/') || specifier.includes(':')) throw error
    // Retain ESM conditions. require.resolve would select a package's CommonJS
    // branch and change default-import semantics in the Windows-only witness.
    return next(specifier, {...context, parentURL: dependencyRoot})
  }
}})

