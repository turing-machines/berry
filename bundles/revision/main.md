---
name: revise
description: Draft an answer, classify it, prepare a revision in code, and generate the final answer.
language: javascript
input: {type: string}
tools: [generator, classify, prepare_revision]
---
export function step({ state, input, results }) {
  const consume = results.map(result => result.id)
  const call = (phase, target, args, draft = null) => ({
    state: { phase, draft }, consume, calls: [{ target, args }]
  })

  if (state === null) {
    return call('draft', 'generator', {
      request: input, instruction: 'Prepare the first draft.'
    })
  }

  const outcome = results[0].outcome
  const finish = () => ({ state, consume, calls: [], result: outcome })
  if (outcome.status !== 'completed') return finish()

  if (state.phase === 'draft') {
    return call('check', 'classify', {
      request: input, draft: outcome.content
    }, outcome.content)
  }

  if (state.phase === 'check') {
    return call('prepare', 'prepare_revision', {
      request: input, draft: state.draft, quality: outcome.content.quality
    })
  }

  if (state.phase === 'prepare') {
    return call('final', 'generator', outcome.content)
  }

  return finish()
}
