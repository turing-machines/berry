import assert from 'node:assert/strict'
import type {Value} from '../../runtime/memory/value.ts'
import {scenario} from '../scenario.ts'
import {cliPackage} from '../fixtures/cli-package.ts'

const text = {type: 'string'}
const object = (properties: object) => ({type: 'object', properties, required: Object.keys(properties), additionalProperties: false})
const strings = {type: 'array', items: text, minItems: 2, maxItems: 4}
const expected = {
  invoice: ['invoice_kind', 'invoice_explain'], support: ['support_priority', 'support_plan'],
  extraction: ['document_kind', 'extract_contact'], comparison: ['comparison_kind', 'analyze_option', 'analyze_option', 'compare_options'],
  selection: ['copy_kind', 'copy_draft', 'copy_draft', 'choose_copy'], revision: ['review_draft', 'revise_draft', 'review_draft'],
}

export default scenario({id: 'cli-compositions', version: '1', boundary: 'api', resources: ['cli'], modelMode: 'live',
  timeoutMs: 420000, evidenceBytes: 33554432,
  description: 'Build a package and execute live classifier, structured generation and native JavaScript compositions through the installed CLI host.',
  async run(context) {
    const project = await cliPackage(context, 'eval.complex-agents')
    const requested = context.input.cases ?? Object.keys(expected)
    assert.ok(Array.isArray(requested) && requested.length && requested.every(name => Object.hasOwn(expected, name)))
    assert.equal(new Set(requested).size, requested.length)
    const classify = (name: string, choices: Record<string, string>, prompt: string) => project.source(name,
      {kind: 'classification', outputSchema: {oneOf: Object.entries(choices).map(([value, description]) => ({const: value, description}))}}, prompt)
    const generate = (name: string, output: object, prompt: string) => project.source(name, {kind: 'generation', outputSchema: output}, prompt)
    await classify('invoice_kind', {sale: 'A positive customer purchase', refund: 'A return or refund'}, 'Classify the original request.')
    await generate('invoice_explain', object({text}), 'Explain the supplied computed invoice. Preserve the exact total in cents; never recalculate or invent amounts.')
    await project.code('invoice', `const kind = await value(ctx.call('invoice_kind', input))
  const total = input.items.reduce((sum, item) => sum + item.cents * item.quantity, 0)
  return {kind, total, explanation: await value(ctx.call('invoice_explain', {kind, total, currency: input.currency}))}`)
    await classify('support_priority', {urgent: 'Production is down or customer data is inaccessible', normal: 'A general question without an outage'}, 'Classify urgency from the original report.')
    await generate('support_plan', object({actions: strings}), 'Give two to four concrete, distinct troubleshooting actions for the supplied incident. Do not claim to have executed them.')
    await project.code('support', `const priority = await value(ctx.call('support_priority', input))
  const plan = await value(ctx.call('support_plan', {priority, incident: input}))
  return {priority, actions: [...new Set(plan.actions)]}`)
    await classify('document_kind', {contact: 'Contact information with an email and person name', prose: 'Other prose'}, 'Classify the original document.')
    await generate('extract_contact', object({name: text, email: text}), 'Extract the exact person name and email from the supplied contact text. No invented fields.')
    await project.code('extraction', `const kind = await value(ctx.call('document_kind', input))
  if (kind !== 'contact') return {kind}
  const contact = await value(ctx.call('extract_contact', input))
  return {kind, name: contact.name.trim(), email: contact.email.trim().toLowerCase()}`)
    await classify('comparison_kind', {tradeoff: 'Compare alternatives for a concrete choice', explanation: 'Explain a single subject'}, 'Classify the task.')
    await generate('analyze_option', object({option: text, strengths: strings, limits: strings}), 'Analyze the supplied option for the stated requirements. Keep its exact option label.')
    await generate('compare_options', object({recommendation: text, caveats: strings}), 'Compare the supplied independent analyses for the original requirements. Make a conditional recommendation and state limitations.')
    await project.code('comparison', `const kind = await value(ctx.call('comparison_kind', input))
  const analyses = await Promise.all(input.options.map(option => value(ctx.call('analyze_option', {option, requirements: input.requirements}))))
  return {kind, analyses, decision: await value(ctx.call('compare_options', {requirements: input.requirements, analyses}))}`)
    await classify('copy_kind', {tagline: 'A short product tagline', paragraph: 'Long explanatory copy'}, 'Classify the requested writing format.')
    await generate('copy_draft', object({text}), 'Write one concise candidate for the supplied brief and angle. Respect all constraints, without claiming unsupported product guarantees.')
    await classify('choose_copy', {first: 'The first candidate better satisfies the complete original brief', second: 'The second candidate better satisfies the complete original brief'}, 'Compare both candidates against the original brief, then select one.')
    await project.code('selection', `const kind = await value(ctx.call('copy_kind', input))
  const drafts = await Promise.all(['clear utility', 'memorable benefit'].map(angle => value(ctx.call('copy_draft', {brief: input, angle}))))
  const selected = await value(ctx.call('choose_copy', {brief: input, first: drafts[0], second: drafts[1]}))
  return {kind, drafts, selected, text: drafts[selected === 'first' ? 0 : 1].text}`)
    await classify('review_draft', {revise: 'The draft violates at least one explicit requirement', accept: 'The draft satisfies all explicit requirements'}, 'Check the original requirements against this exact draft. Judge only supplied evidence.')
    await generate('revise_draft', object({text}), 'Rewrite the draft as a plain instruction the reader can follow. Preserve the required subject. Remove each unsupported guarantee completely, including implied promises about security, availability or results. Return only the revised sentence.')
    await project.code('revision', `const before = await value(ctx.call('review_draft', input))
  const revised = before === 'revise' ? await value(ctx.call('revise_draft', input)) : {text: input.draft}
  const after = await value(ctx.call('review_draft', {requirements: input.requirements, draft: revised.text}))
  return {before, after, text: revised.text}`)
    const inputs: Record<string, Value> = {
      invoice: {request: 'Charge this purchase', currency: 'USD', items: [{cents: 1299, quantity: 3}, {cents: 250, quantity: 2}]},
      support: 'Production checkout is down for all customers following a database deployment. Payment submissions time out.',
      extraction: 'Contact: Ada Lovelace. Email: ADA@EXAMPLE.TEST. Please send the report tomorrow.',
      comparison: {requirements: 'Choose storage for a small offline desktop app with one local writer and no database server.', options: ['SQLite', 'PostgreSQL']},
      selection: 'Write a short tagline for a local note-taking app. Emphasize organizing ideas. No guarantees about security or productivity.',
      revision: {requirements: 'Write one practical instruction asking the reader to make a backup. Do not make any product guarantee or promise a result.', draft: 'Our product guarantees zero data loss forever.'},
    }
    const host = await project.start()
    const attempts = await Promise.allSettled(requested.map(async (name: keyof typeof expected) => {
      const result = await host.run(name, inputs[name]!)
      const children = expected[name]
      for (const target of new Set(children)) assert.equal(result.calls(target).length, children.filter(item => item === target).length, name + '/' + target)
      const value = result.value as any
      if (name === 'invoice') {assert.equal(value.kind, 'sale'); assert.equal(value.total, 4397)}
      if (name === 'support') {assert.equal(value.priority, 'urgent'); assert.ok(value.actions.length >= 2)}
      if (name === 'extraction') {assert.equal(value.name, 'Ada Lovelace'); assert.equal(value.email, 'ada@example.test')}
      if (name === 'comparison') {assert.equal(value.kind, 'tradeoff'); assert.deepEqual(value.analyses.map((item: any) => item.option), ['SQLite', 'PostgreSQL'])}
      if (name === 'selection') {assert.equal(value.kind, 'tagline'); assert.equal(value.text, value.drafts[value.selected === 'first' ? 0 : 1].text)}
      if (name === 'revision') {assert.equal(value.before, 'revise'); assert.equal(value.after, 'accept'); assert.match(value.text, /\b(?:back\s+up|backups?)\b/i); assert.doesNotMatch(value.text, /guarantee|zero data loss|at all times/i)}
    }))
    const failures = attempts.flatMap((attempt, index) => attempt.status === 'rejected' ? [{name: requested[index], error: String(attempt.reason)}] : [])
    await context.evidence.json('failures', failures)
    assert.deepEqual(failures, [])
    await context.evidence.json('retention', {requested, reopened: await host.reopen()})
  },
  graders: [{id: 'connected-compositions', version: '1', required: true, async assess(evidence) {
    const retained = await evidence.json<{requested: string[]; reopened: number}>('retention')
    return {status: retained.reopened === retained.requested.length ? 'pass' : 'fail',
      explanation: 'The selected compositions executed their required child calls and retained each result across restart.', evidence: ['retention', 'failures']}
  }}],
})
