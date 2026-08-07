import { decide, initial } from './core.js'

/**
 * The imperative shell: many dependencies, almost no branches. It performs
 * the effects the core described and folds every outcome back in as an
 * event. Read the switch below — there is not one business decision in it,
 * and that is the acceptance test for a shell.
 */
export class Shell {
  constructor(deps) {
    this.deps = deps
    this.state = initial
    this.events = []
  }

  async send(event) {
    this.events.push(event)
    const { state, effects } = decide(this.state, event)
    this.state = state
    for (const e of effects) await this.perform(e)
    return this.state
  }

  async perform(effect) {
    switch (effect.kind) {
      case 'model.step': {
        const out = await this.deps.model.step(effect.words, effect.tools)
        return this.send({ kind: 'model.replied', text: out.text, calls: out.calls })
      }
      case 'run': {
        const output = await this.deps.run(effect.tool, effect.args)
        return this.send({ kind: 'ran', id: effect.id, output })
      }
      case 'fault':
        return this.send({ kind: 'ran', id: effect.id, output: `FAULT: ${effect.text}` })
      case 'record':
        return this.deps.record?.(effect)
      default:
        throw new Error(`the shell cannot perform "${effect.kind}" — the core described an effect nobody runs`)
    }
  }
}

if (import.meta.filename === process.argv[1]) {
  const shell = new Shell({
    model: async (words) => ({ text: `heard: ${words}`, calls: [{ id: 'c1', tool: 'echo', args: { v: 'hi' } }] }),
    run: async (tool, args) => `${tool}(${JSON.stringify(args)})`,
  })
  shell.deps.model = { step: shell.deps.model }
  await shell.send({ kind: 'equip', name: 'echo', value: { params: { v: 'the word' } } })
  await shell.send({ kind: 'ask', words: 'say hi' })
  console.log(shell.state.log.join('\n'))
}
