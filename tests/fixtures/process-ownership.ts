import assert from 'node:assert/strict'
import {SystemClock} from '../../adapters/clock/system.ts'

const clock = new SystemClock()

const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))

async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean) {
  const deadline = Date.now() + 10000
  for (;;) {const value = await read(); if (accept(value)) return value; assert.ok(Date.now() < deadline, 'Observation deadline reached'); await clock.wait(50)}
}

export {clock, environment, until}
