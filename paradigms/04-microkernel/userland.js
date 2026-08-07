import { Kernel } from './kernel.js'
import { call } from './syscalls.js'

/**
 * Userland: everything the kernel refuses to know. Note that a "tool" here
 * is a CELL — data the kernel interprets — not a module the kernel
 * imports. That is the difference between a system you extend by
 * deploying and a system where creation IS installation.
 *
 * The interpreter below is the machine's whole userland semantics, and it
 * is deliberately tiny: a cell holding `{ steps: [...] }` is a program in
 * terms of the waist itself.
 */
export const boot = () => {
  const kernel = new Kernel()
  const sys = {
    interpret(program, args, by) {
      if (typeof program === 'string') return program.replaceAll(/\$\{(\w+)\}/g, (_, k) => String(args?.[k] ?? ''))
      if (Array.isArray(program?.steps)) {
        let last
        for (const step of program.steps)
          last = call(kernel, sys, step.op, substitute(step.args, { ...args, _: last }), by)
        return last
      }
      throw new Error('a runnable cell is a template string or { steps: [...] }')
    },
  }
  return { kernel, sys, call: (name, args, by) => call(kernel, sys, name, args, by) }
}

/** Deep: a step's args nest, and a substitution that stops at depth one is
 * a rule the author has to remember — the class of bug this whole tree is
 * about. Total over every shape, so an unknown value passes through. */
const substitute = (v, env) =>
  typeof v === 'string'
    ? v.replaceAll(/\$\{(\w+)\}/g, (_, key) => String(env?.[key] ?? ''))
    : Array.isArray(v)
      ? v.map((x) => substitute(x, env))
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substitute(x, env)]))
        : v

if (import.meta.filename === process.argv[1]) {
  const m = boot()
  // Build a tool at runtime, out of the waist alone — no deploy, no import.
  m.call('lay', { key: 'tools/greet', value: 'hello, ${who} — from a cell' })
  console.log(m.call('run', { at: 'tools/greet', args: { who: 'world' } }))

  // And a composite one, written in terms of the waist itself.
  m.call('lay', {
    key: 'tools/announce',
    value: { steps: [{ op: 'run', args: { at: 'tools/greet', args: { who: '${who}' } } }, { op: 'say', args: { words: '${_}' } }] },
  })
  const seq = m.call('run', { at: 'tools/announce', args: { who: 'berry' } })
  console.log('recorded at', seq, '→', m.call('read', { at: seq }))
  console.log('waist never grew; record:', m.kernel.record.length, 'entries')
}
