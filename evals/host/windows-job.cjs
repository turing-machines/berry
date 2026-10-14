// Installed host boundary for Windows workload launchers. Frozen evaluations
// retain their sources; only their external OS lifetime helper is selected here.
const {readFileSync} = require('node:fs')
const {resolve, dirname, basename} = require('node:path')
const {createHash} = require('node:crypto')
const {syncBuiltinESMExports} = require('node:module')
const childProcess = require('node:child_process')

function select(command, args, receiptPath) {
  if (typeof command !== 'string' || !Array.isArray(args) || ![3, 5].includes(args.length) ||
      !/^job-[a-f0-9]{64}\.exe$/i.test(basename(command))) return command
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'))
  if (receipt.protocol !== 'berry-workload-job/v1') throw new Error('Unknown installed Windows workload helper protocol')
  const path = resolve(command)
  if (![receipt.cacheDirectory, dirname(receipt.hostExecutable)].some(root => resolve(root) === dirname(path))) return command
  if (createHash('sha256').update(readFileSync(receipt.hostExecutable)).digest('hex') !== receipt.sha256)
    throw new Error('Installed Windows workload helper differs from its delivery receipt')
  if (path !== receipt.hostExecutable)
    process.stderr.write('[host] Windows workload helper selected from installed host: ' + receipt.sha256 + '\n')
  return receipt.hostExecutable
}

// The host supplies this option to its Linux descendants only. ESM named
// imports and CommonJS callers must observe exactly the same dispatch boundary.
if (process.platform === 'linux' && process.env.BERRY_WORKLOAD_WINDOWS_JOB) {
  function bound(options) {
    if (!options?.env?.BERRY_WORKLOAD_ID || options.env.BERRY_WORKLOAD_ID !== process.env.BERRY_WORKLOAD_ID) return options
    const option = '--require=' + JSON.stringify(__filename)
    const existing = options.env.NODE_OPTIONS || ''
    return {...options, env:{...options.env,
      BERRY_WORKLOAD_WINDOWS_JOB:options.env.BERRY_WORKLOAD_WINDOWS_JOB ?? process.env.BERRY_WORKLOAD_WINDOWS_JOB,
      NODE_OPTIONS:existing.includes(option) ? existing : (existing + ' ' + option).trim()}}
  }
  function wrap(original) {
    return function(command, args, ...rest) {
      // Nightly workers use spawn with a filtered environment, sometimes
      // through taskset. Preserve the same binding as fork, without leaking
      // credentials or injecting Linux paths into an isolated executable.
      if (command === process.execPath || command === '/usr/bin/taskset' &&
          Array.isArray(args) && args[0] === '-c' && args[2] === process.execPath) {
        if (Array.isArray(args)) rest[0] = bound(rest[0])
        else if (args && typeof args === 'object') args = bound(args)
      }
      return Reflect.apply(original, this, [select(command, args, process.env.BERRY_WORKLOAD_WINDOWS_JOB), args, ...rest])
    }
  }
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    const original = childProcess[name], wrapped = wrap(original)
    // execFile's native Promise contract returns both streams and its child.
    // Dispatch that contract through the same selection, never around it.
    const custom = Symbol.for('nodejs.util.promisify.custom')
    if (original[custom]) Object.defineProperty(wrapped, custom, {value: wrap(original[custom])})
    childProcess[name] = wrapped
  }
  const fork = childProcess.fork
  childProcess.fork = function(modulePath, args, options) {
    // Frozen desktop runners deliberately filter worker environments. Preserve
    // only this host's dispatch binding, never the parent's other options or
    // credentials. Filesystem-isolated subjects keep their custom execPath.
    if (Array.isArray(args) && (!options?.execPath || options.execPath === process.execPath)) options = bound(options)
    return Reflect.apply(fork, this, [modulePath, args, options])
  }
  syncBuiltinESMExports()
}
module.exports = {select}
