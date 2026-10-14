import {readFileSync, readlinkSync} from 'node:fs'

// Self-observation only. The hosting adapter joins these fields to its actual
// process/container owner before they can become termination evidence.
export function processScope() {
  if (process.platform !== 'linux') return null
  if (readlinkSync('/proc/self') !== String(process.pid)) throw new Error('Process scope requires its original procfs namespace')
  const raw = readFileSync('/proc/self/stat', 'utf8')
  const startTicks = raw.slice(raw.lastIndexOf(')') + 2).trim().split(/\s+/)[19]!
  if (raw.length > 8192 || !raw.startsWith(process.pid + ' (') || !/^[1-9][0-9]*$/.test(startTicks)) throw new Error('Invalid kernel process scope')
  return Object.freeze({kind: 'linux-process-v1' as const, pid: process.pid, startTicks,
    bootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(), pidNamespace: readlinkSync('/proc/self/ns/pid')})
}
