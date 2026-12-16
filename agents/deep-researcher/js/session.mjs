import {attachmentSource} from './attachment.mjs'
import {documentLinks, reportMarkdown, reviewedReport} from './report.mjs'
import {completed, valueOf} from './tools.ts'
import {findingId, findingsKey, sourcesKey} from './question.mjs'
import {documentUrl} from './sources.ts'

// Reading the saved evidence, reviewing it and correcting references must remain possible after research.
const publicationCalls = 8

function dispatch(input, turn) {
  if (input != null) {
    const nextTurn = turn + 1
    return {resume: next, state: nextTurn,
      wait: {operation: 'call', binding: './session.mjs#investigate_question', input,
        access: {state: {scope: 'question-' + nextTurn}}, io: {output: 'parent'}}}
  }
  return {resume: received, state: turn, wait: {operation: 'io.read'}}
}

export function receive(input) {
  return dispatch(input, 0)
}

export function received({message, state}) {
  return message.done ? null : dispatch(message.value, state ?? 0)
}

export function next(step) {
  completed(step)
  return dispatch(null, step.state ?? 0)
}

// The question call owns the supplied files and its kernel-scoped State namespace.
export async function investigate_question(input, ctx) {
  const parts = typeof input === 'string' ? [{text: input}]
    : Array.isArray(input?.parts) ? input.parts
    : [{text: typeof input?.question === 'string' ? input.question
      : typeof input?.query === 'string' ? input.query
      : typeof input?.prompt === 'string' ? input.prompt
      : typeof input?.message === 'string' ? input.message
      : typeof input?.text === 'string' ? input.text
      : JSON.stringify(input ?? '')}]
  const question = parts.flatMap(part => typeof part?.text === 'string' ? [part.text] : []).join('\n').trim() || 'Analyze the attached files.'
  const attachments = [], issues = []
  for (const part of parts) {
    if ('text' in part) continue
    try {
      if (!part.file) throw new Error('A retained file is required.')
      await ctx.io.write({progress: 'Reading attachment ' + (part.filename || 'file')})
      const source = await attachmentSource(part, question, ctx)
      attachments.push(source)
      issues.push(...source.issues.map(issue => source.filename + ': ' + issue))
    } catch (error) {issues.push((part.filename || 'Attachment') + ': ' + error.message)}
  }
  const request = {question, links: documentLinks(question), attachments, issues, date: new Date().toISOString().slice(0, 10)}
  return {resume: research_report, state: {request}, wait: {operation: 'call', binding: 'evidence_scope', input: request}}
}

export async function research_report({state: {request, corrected}, outcome}, ctx) {
  const action = completed({outcome})
  const {question, attachments, issues} = request
  const scope = 'query' in action ? 'public_research' : action.openSuppliedLinks ? 'supplied_documents' : 'offline'
  // A restriction needs a user instruction. An invalid selection cannot grant network access.
  const correction = scope === 'public_research' ? null
    : !action.instruction.trim() || !question.includes(action.instruction) ? 'The proposed access instruction is not a nonblank excerpt of the question.'
    : action.openSuppliedLinks && !request.links.length ? 'There are no supplied URLs to open.' : null
  if (correction) {
    if (corrected) return publish(question, [...issues, 'Could not establish the source restriction from the request.'], {blocks: []}, ctx)
    return {resume: research_report, state: {request, corrected: true},
      wait: {operation: 'call', binding: 'evidence_scope', input: {...request, correction}}}
  }
  if (scope === 'offline' && !attachments.some(source => source.sections.length || source.pdf))
    return publish(question, [...issues, 'There is no readable document in the selected source scope.'], {blocks: []}, ctx)
  if (scope === 'public_research' && ctx.remainingCalls > publicationCalls)
    return {resume: searched, state: {request}, wait: {operation: 'call', binding: './sources.ts#search_sources',
      input: {query: action.query.trim()}, access: {calls: ctx.remainingCalls - publicationCalls}, io: {output: 'parent'}}}
  return startInvestigation(request, scope, ctx)
}

export function searched({state: {request}, outcome}, ctx) {
  const leads = outcome.status === 'completed' ? outcome.value : []
  const issues = outcome.status === 'completed' ? request.issues : [...request.issues, 'Initial search ended early (' + outcome.status + ').' + reason(outcome)]
  return startInvestigation({...request, leads, issues}, 'public_research', ctx)
}

function startInvestigation(request, scope, ctx) {
  const {question, issues} = request
  const calls = ctx.remainingCalls - publicationCalls
  if (calls <= 0) return publish(question, [...issues, 'The remaining call allowance was insufficient to start the investigation.'], {blocks: []}, ctx)
  const state = {question, gaps: [...issues], ...(scope === 'public_research' && {publicRequest: request})}
  const firstPass = state.publicRequest && calls > 2 * publicationCalls ? Math.ceil(calls / 2) : calls
  return investigation(state, {request, scope}, firstPass, ctx)
}

function investigation(state, input, calls, ctx) {
  const reserve = Math.min(publicationCalls, Math.floor(calls / 2))
  const timeout = Math.max(1, Math.floor(ctx.remainingTimeMs / 2))
  return {resume: investigated, state: {...state, scope: input.scope}, wait: {operation: 'call', binding: './session.mjs#gather', input,
    access: {calls: calls - reserve, timeout}, io: {output: 'parent'}}}
}

export async function gather({request, scope, evidenceGap}, ctx) {
  const {question} = request, sources = [...request.attachments]
  if (scope === 'supplied_documents') {
    for (const url of request.links) {
      try {sources.push(await valueOf(ctx.call('./sources.ts#captureWeb', {url, question})))}
      catch { /* captureWeb already reported this unreadable edition. */ }
    }
  }
  const input = {...request, attachments: sources, scope, ...(evidenceGap && {evidenceGap})}
  if (scope !== 'public_research' && !sources.some(source => source.sections.length || source.pdf))
    return {proposal: '', gaps: ['There is no readable document in the selected source scope.']}
  if (scope === 'public_research' && evidenceGap && ctx.remainingCalls >= 6) {
    const {value} = await valueOf(ctx.call('state_read', {key: sourcesKey}))
    const openedSources = value ?? []
    return {resume: readingSelected, state: {...input, openedSources}, wait: {operation: 'call', binding: 'select_reading',
      input: {question, evidenceGap, leads: request.leads ?? [], opened: openedSources.map(s => ({url: s.url, title: s.title ?? ''}))},
      access: {calls: Math.floor(ctx.remainingCalls / 2), timeout: Math.max(1, Math.floor(ctx.remainingTimeMs / 2))}, io: {output: 'parent'}}}
  }
  return author(input)
}

export async function readingSelected({state, outcome}, ctx) {
  const url = outcome.status === 'completed' ? documentUrl(outcome.value.url) : undefined
  if (!url) return author(state)
  let source = state.openedSources.find(source => source.url === url)
  if (!source) {
    try {
      source = await valueOf(ctx.call('./sources.ts#captureWeb', {url, question: state.evidenceGap}))
      state.openedSources.push(source)
    } catch (error) {
      return author({...state, issues: [...state.issues, 'Could not open the selected source: ' + error.message]})
    }
  }
  if ((!source.sections.length && !source.pdf) || ctx.remainingCalls < 5) return author(state)
  return {resume: readingFinished, state, wait: {operation: 'call', binding: './sources.ts#delegate_reading',
    input: {question: state.evidenceGap, ...(source.sections.length && {sections: source.sections}),
      ...(source.pdf && {pdf: source.pdf})}, io: {output: 'parent'}}}
}

export function readingFinished({state, outcome}) {
  return author({...state, reading: outcome.status === 'completed' ? outcome.value : 'Reading ended early (' + outcome.status + ').'})
}

function author(input) {
  // Revoke public network tools monotonically via ChildAccess.deny rather than
  // enumerating every transitive internal helper in an allowlist.
  return {resume: gathered, state: null, wait: {operation: 'call', binding: 'investigate', input, io: {output: 'parent'},
    ...(input.scope !== 'public_research' && {access: {deny: ['search_sources', 'examine', 'web_search',
      ...(input.scope === 'offline' ? ['web_download'] : [])]}})}}
}

export function gathered({outcome}) {
  if (outcome.status === 'completed') return {proposal: outcome.value.markdown, citations: outcome.value.citations, gaps: []}
  return {proposal: '', gaps: ['Investigation ended early (' + outcome.status + ').' + reason(outcome)]}
}

function reason(outcome) {
  const value = outcome.value?.message ?? outcome.value?.error ?? outcome.value
  return typeof value === 'string' ? ' ' + value : ''
}

export function investigated({state, outcome}, ctx) {
  const research = outcome.status === 'completed' ? outcome.value : gathered({outcome})
  state.gaps.push(...research.gaps)
  if (research.citations?.length) {
    const calls = ctx.remainingCalls - publicationCalls
    if (calls > 0) return {resume: finalFindingChecked, state: {...state, proposal: research.proposal},
      wait: {operation: 'call', binding: './findings.ts#record_findings', input: {blocks: [{markdown: research.proposal, citations: research.citations}]},
        access: {calls, ...(state.scope === 'offline' && {deny: ['web_download']})}, io: {output: 'parent'}}}
    state.gaps.push('The remaining call allowance was insufficient to check the final submitted passages.')
  }
  return reviewFindings(state, research.proposal, ctx)
}

export function finalFindingChecked({state, outcome}, ctx) {
  if (outcome.status !== 'completed') state.gaps.push('Final citation check ended early (' + outcome.status + ').' + reason(outcome))
  else for (const block of outcome.value.rejected) state.gaps.push(block.reason ?? 'The final answer cited an unknown passage.')
  return reviewFindings(state, state.proposal, ctx)
}

async function reviewFindings(state, proposal, ctx) {
  const {question, gaps, publicRequest, previous} = state
  const {value} = await valueOf(ctx.call('state_read', {key: findingsKey}))
  const blocks = value ?? []
  const canInvestigate = !!publicRequest && ctx.remainingCalls > publicationCalls + 2
  if (!blocks.length) {
    if (canInvestigate) return investigation({question, gaps}, {request: publicRequest, scope: 'public_research', evidenceGap: question},
      ctx.remainingCalls - publicationCalls, ctx)
    return publish(question, [...gaps, 'The investigation saved no cited findings.'], {blocks: []}, ctx)
  }
  const passages = {}, numbers = new Map(), claims = []
  for (const [index, block] of blocks.entries()) {
    const citations = block.citations.map(({section, paragraph, ...source}) => {
      const key = section + '.' + paragraph
      if (!numbers.has(key)) {
        const number = numbers.size + 1
        numbers.set(key, number)
        passages[number] = source
      }
      return numbers.get(key)
    })
    claims.push({id: findingId(index), markdown: block.markdown, citations})
  }
  await ctx.io.write({progress: 'Checking the report against its cited passages.'})
  const draft = {question, proposal, claims, passages, canInvestigate}
  if (previous && claims.length === previous.count)
    return publish(question, [...gaps, ...previous.problems, 'The follow-up found no additional cited findings.'], previous.report, ctx)
  return {resume: reviewed, state: {draft, gaps, ...(publicRequest && {publicRequest})},
    wait: {operation: 'call', binding: 'review', input: draft}}
}

export async function reviewed({state, outcome}, ctx) {
  const {draft, gaps, rejected, publicRequest} = state
  if (outcome.status !== 'completed') gaps.push('Report verification ended early (' + outcome.status + ').' + reason(outcome))
  const problems = [], decision = outcome.status === 'completed' ? outcome.value : rejected
  const report = await reviewedReport(draft, decision, problems, ctx)
  const evidenceGap = decision?.evidenceGap?.trim(), calls = ctx.remainingCalls - publicationCalls
  if (outcome.status === 'completed' && publicRequest && draft.canInvestigate && evidenceGap && calls > 0) {
    await ctx.io.write({progress: 'Investigating an unresolved premise: ' + evidenceGap})
    return investigation({question: draft.question, gaps, previous: {count: draft.claims.length, report, problems}},
      {request: publicRequest, scope: 'public_research', evidenceGap}, calls, ctx)
  }
  if (problems.length && !rejected && outcome.status === 'completed' && ctx.remainingCalls >= 2) {
    return {resume: reviewed, state: {...state, rejected: decision}, wait: {operation: 'call', binding: 'review',
      input: {...draft, rejected: decision, correction: problems}}}
  }
  if (!report.answered && decision) problems.push('The review established no cited answer to the question.')
  return publish(draft.question, [...gaps, ...problems], report, ctx)
}

async function publish(question, gaps, edition, ctx) {
  await ctx.io.write(reportMarkdown(question, gaps, edition))
  return null
}
