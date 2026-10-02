---
name: advance_development
description: Advance one bounded development stage while retaining exact candidates and acceptance obligations.
language: javascript
input:
  type: object
output:
  type: object
tools:
  - plan_development
  - implement_change
  - verify_requirement
  - review_requirement
  - inspect_agent
  - inspect_services
next:
  select: $.output.transition
  cases:
    continue: advance_development
    complete: null
    blocked: null
---
import {validatePlan, componentScope, componentIdentity, implemented, subject, reviewed, accepted, progress} from './plan.js'
import {candidate, material, observations, previousObservations, inspect} from './evidence.js'

export default async function(input, tools, context) {
  const state = input.carry?.action ? input.carry : {
    action: 'plan', plan: null, artifacts: [], services: [], selections: [],
    checks: [], completed: [], change: 0, feedback: input.problems ?? [], proposal: null, observation: null, observations: [],
  }
  let stageCall = null
  const stage = async (name, input) => {
    const pending = tools[name](input)
    const receipt = await context.receipt(pending)
    stageCall = {name, receipt}
    const value = await pending
    stageCall = null
    state.stageFailure = null
    return {value, receipt}
  }
  const stop = reason => progress(input, state, 'Development retained with an unresolved requirement.', true, [reason])
  const replan = (feedback, summary) => {
    state.feedback = [{plan: state.plan, ...feedback}]
    state.plan = null
    state.action = 'plan'
    state.observation = null
    return progress(input, state, summary)
  }
  const review = async evidence => {
    const reviewSubject = evidence.phase === 'plan' ? evidence.plan : evidence.requirement
    const reviewIdentity = JSON.stringify({subject: reviewSubject, artifacts: state.artifacts,
      // Source bytes follow exact prepared roots. Runtime evidence additionally
      // follows its recorded observations; a new complete observation is not the
      // same refused request merely because the requirement is unchanged.
      observation: evidence.observation ? {
        tests: evidence.observation.tests?.map(test => test.executionId).sort(),
        calls: evidence.observation.calls?.map(call => call.id).sort()} : null})
    if (state.capacityRefusals?.includes(reviewIdentity)) {
      throw Object.assign(new Error('Unchanged review capacity refusal'), {reviewSubject, reviewIdentity,
        outcome: {status: 'failed', content: {error: {type: 'context_length_exceeded'}}}})
    }
    let result, receipt
    try { ({value: result, receipt} = await stage('review_requirement', evidence)) }
    catch (error) {
      if (error.outcome?.status === 'failed' && error.outcome.content?.error?.type === 'context_length_exceeded') {
        error.reviewSubject = reviewSubject
        error.reviewIdentity = reviewIdentity
      }
      throw error
    }
    if (!['accepted', 'revise', 'observe', 'blocked', 'replan'].includes(result.decision)) throw new Error('Invalid review decision')
    return {...result, receipt}
  }
  try {
    if (!state.plan) {
      const {value: plan} = await stage('plan_development', {feedback: state.feedback,
        artifacts: state.artifacts, services: state.services, selections: state.selections,
        observations: state.observations ?? [], proposal: state.proposal, implementation: state.implementation ?? null})
      try { validatePlan(plan) }
      catch (error) {
        state.feedback = [{plan, problems: [error.message]}]
        return progress(input, state, 'Plan needs correction.', false, [error.message])
      }
      const assessment = await review({phase: 'plan',
        requirement: 'The plan covers the exact request with complete, executable obligations and useful bounded changes. The verifier operates candidate services, files and browser Tools; it cannot restart its owning machine. External verification belongs to its caller only when explicitly assigned in the original request.', plan})
      if (assessment.decision !== 'accepted') {
        state.feedback = [{plan, assessment}]
        return progress(input, state, 'Plan is not accepted.', assessment.decision === 'blocked', ['Plan review: ' + assessment.decision])
      }
      state.plan = plan
      state.action = 'implement'
      state.change = 0
      state.completed = []
      state.observation = null
      state.feedback = []
      state.reportFailures = []
      // Correcting a derived obligation does not discard an existing candidate.
      // Verify it directly when its complete component mapping still fits.
      if (componentScope(plan, plan.changes[0].components).every(id => state.artifacts.some(artifact => artifact.component === id))) {
        try { await candidate(tools, plan, state); state.action = 'verify' }
        catch (error) { if (error.outcome) throw error }
      }
      return progress(input, state, 'Development plan accepted; next stage: ' + state.action + '.')
    }
    const change = state.plan.changes[state.change]
    if (state.action === 'implement') {
      const {value: proposal, receipt} = await stage('implement_change', {change,
        artifacts: state.artifacts, services: state.services,
        selections: state.selections, feedback: state.feedback, proposal: state.proposal, implementation: state.implementation ?? null})
      state.proposal = proposal
      state.implementation = {receipt, summary: proposal.summary}
      try {
        if (!['ready', 'replan', 'blocked'].includes(proposal.decision)) throw new Error('Implementation report needs decision: ready, replan or blocked. Ready requires the change candidates; replan corrects an impossible derived stage; blocked identifies an unavailable required capability. Preserve exact completed work in every case.')
        await candidate(tools, state.plan, proposal)
        if (proposal.decision === 'ready' && change.components.some(id => !proposal.artifacts.some(item => item.component === id)))
          throw new Error(`The change omitted a component candidate. Change=${change.id}; missing components=${JSON.stringify(change.components.filter(id => !proposal.artifacts.some(item => item.component === id)))}. Report the exact retained prepared root and content scope for each missing component.`)
        // Component labels belong to the accepted plan. Replanning may rename,
        // split or merge them; candidate() checks complete retained ownership.
        for (const previous of state.artifacts) if (state.plan.components.some(item => item.id === previous.component)
          && !proposal.artifacts.some(item => item.component === previous.component))
          throw new Error(`A completed component was omitted from the candidate mapping. Component=${previous.component}; retained root=${previous.root}. Preserve this component in the complete candidate report, using its unchanged root unless this change actually replaces it.`)
      } catch (error) {
        // A request to correct an impossible plan must not itself require a
        // valid candidate under that plan. Keep the proposal and its receipt;
        // an invalid report never replaces the last validated candidate.
        if ((!error.outcome || error.outcome.status === 'failed') && ['replan', 'blocked'].includes(proposal.decision)) {
          const problem = error.outcome ?? {message: error.message}
          if (proposal.decision === 'replan') return replan({change, proposal, receipt, problems: [problem]},
            'Implementation requested planning repair; its report and completed work remain retained.')
          return stop('Implementation blocked: ' + proposal.summary + '. Candidate report remains unvalidated: ' + JSON.stringify(problem))
        }
        if (error.outcome) throw error
        // Ownership and service membership are sets. Reordering them or changing
        // report prose is not progress, including an A -> B -> A repair cycle.
        const failure = JSON.stringify({change: change.id, artifacts: proposal.artifacts.map(item => ({
          component: item.component, root: item.root, sources: [...item.sources].sort(), resources: [...item.resources].sort(),
        })).sort((a, b) => a.component.localeCompare(b.component)), services: [...proposal.services].sort(),
          selections: proposal.selections.map(({id, version, root}) => ({id, version, root})).sort((a, b) => a.id.localeCompare(b.id)),
          error: error.message})
        if (state.reportFailures?.includes(failure)) return replan({change, proposal, receipt: state.implementation.receipt,
          problems: [error.message]}, 'A previously rejected candidate mapping has returned; correct the plan before further implementation.')
        state.reportFailures = [...state.reportFailures ?? [], failure]
        state.feedback = ['Correct candidate identities or missing retained content without rebuilding working artifacts: ' + error.message]
        return progress(input, state, 'Candidate report needs correction.', false, state.feedback)
      }
      state.artifacts = proposal.artifacts
      state.services = proposal.services
      state.selections = proposal.selections
      state.proposal = null
      state.reportFailures = []
      state.observation = null
      if (proposal.decision === 'replan') return replan({change, proposal, receipt: state.implementation.receipt},
        'Implementation identified an invalid stage; retain completed work and correct the plan.')
      if (proposal.decision === 'blocked') return stop('Implementation blocked: ' + proposal.summary)
      // A ready implementation and its independent acceptance are different
      // facts. Review replanning cannot erase the former and repeat its work.
      state.implementations = [...(state.implementations ?? []).filter(item => item.id !== change.id),
        {id: change.id, receipt, subject: componentIdentity(state, change.components)}]
      state.action = 'verify'
      state.feedback = []
      const unchanged = state.plan.requirements.find(item => item.kind === 'source'
        && reviewed(input, state, item)?.decision === 'revise')
      if (unchanged) return replan({requirement: unchanged, assessment: reviewed(input, state, unchanged)},
        'Implementation returned the same rejected source subject; correct the obligation or change boundary before another review.')
      return progress(input, state, proposal.summary + ' Independent verification is pending.')
    }
    let requirement = state.plan.requirements.find(item => change.requirements.includes(item.id) && !accepted(input, state, item))
    if (!requirement) {
      if (!state.completed.includes(change.id)) state.completed.push(change.id)
      const next = state.plan.changes.findIndex(item => !state.completed.includes(item.id))
      if (next >= 0) {
        state.change = next
        state.action = implemented(state, state.plan.changes[next]) ? 'verify' : 'implement'
        return progress(input, state, 'Change accepted; the next planned change is pending.')
      }
      requirement = state.plan.requirements.find(item => !accepted(input, state, item))
      if (!requirement) return progress(input, state, 'The current candidate satisfies every declared obligation.')
      // Later changes invalidate earlier evidence through its exact subject.
      state.change = state.plan.changes.findIndex(item => item.requirements.includes(requirement.id))
    }
    const identity = subject(input, state, requirement)
    const roots = await candidate(tools, state.plan, state)
    // Acceptance keeps the complete subject. Stage prompts select the shared
    // request from this recorded invocation instead of duplicating arguments.
    const {goal, context: priorContext, previous: priorResult, ...scopedIdentity} = identity
    const scope = componentScope(state.plan, requirement.components)
    const evidence = {phase: requirement.kind, ...scopedIdentity,
      change: state.plan.changes.find(item => item.requirements.includes(requirement.id)),
      material: material(state.plan, state.artifacts, roots, requirement),
      acceptance: state.checks.filter(check => {
        const obligation = state.plan.requirements.find(item => item.id === check.id)
        return obligation && componentScope(state.plan, obligation.components).every(id => scope.includes(id))
          && accepted(input, state, obligation)
      }).map(check => ({id: check.id, decision: check.decision, reason: check.reason ?? null, receipt: check.receipt,
        // accepted() compared the full subject against the current candidate.
        // Refer to the exact shared identities instead of copying them into
        // every verdict. The complete original check stays in state/History.
        subject: {requirement: check.subject.requirement, components: check.subject.components.map(item => item.id)}}))}
    const support = evidence.acceptance.map(item => item.receipt.callId).sort()
    const prior = reviewed(input, state, requirement)
    if (requirement.kind === 'source' && prior?.decision === 'revise')
      return stop('The rejected source subject remains unchanged after replanning: ' + requirement.id + '. Preserve the candidate and resolve the rejected obligation or its implementation before another review.')
    if (requirement.kind === 'source' && prior?.decision === 'observe'
      && JSON.stringify(prior.support) === JSON.stringify(support))
      return stop('Source review scope remains unchanged after replanning: ' + requirement.id + '. The retained candidate is not accepted; correct the observation boundary before repeating its review.')
    if (requirement.kind !== 'source') {
      const previous = await previousObservations(tools, state, requirement)
      const {value: report, receipt} = await stage('verify_requirement', {...evidence, feedback: state.feedback,
        previousObservation: state.observation, previousObservations: previous})
      if (!receipt.executionId) throw new Error('Verification must be an independently recorded routine execution')
      try {
        state.observation = await observations(tools, state.artifacts, requirement, receipt.executionId, report, previous)
      }
      catch (error) {
        if (error.outcome) throw error
        state.observation = {...error.observation, verifier: receipt.executionId, observerReport: report, problems: [error.message]}
        state.feedback = [error.message]
      }
      // Even a malformed report has an independently recorded observation.
      // Retain it for report repair; do not make its effects disappear.
      state.observations = [...state.observations ?? [], {subject: identity, verifier: receipt.executionId, report}]
      if (report.services !== undefined) {
        // Lifecycle observations may replace a disposable service without
        // changing candidate bytes. Validate its new live identity before
        // applying the report; former runtime acceptance is then stale.
        try { await candidate(tools, state.plan, {...state, services: report.services}) }
        catch (error) {
          if (error.outcome) throw error
          return stop('The observation changed service membership but its replacement report is invalid: ' + error.message
            + '. Its original report and recorded calls remain retained; recover the exact live service before continuing.')
        }
        state.services = report.services
        identity.services = state.services
        evidence.services = state.services
        evidence.acceptance = evidence.acceptance.filter(check => accepted(input, state,
          state.plan.requirements.find(item => item.id === check.id)))
      }
      if (state.observation.problems?.length && !report.limitations.length)
        return progress(input, state, 'Additional observation is required.', false, state.feedback)
      evidence.observation = state.observation
    }
    const assessment = await review(evidence)
    // Semantic caveats belong to the reviewer. Missing mechanical evidence
    // still cannot become acceptance, even when the model overlooks the gap.
    if (assessment.decision === 'accepted' && state.observation?.problems?.length) {
      state.feedback = state.observation.problems
      return progress(input, state, 'Required recorded evidence is missing.', false, state.feedback)
    }
    state.checks = [...state.checks.filter(check => check.id !== requirement.id),
      {id: requirement.id, subject: identity, support, ...assessment}]
    if (assessment.decision === 'accepted') {
      state.feedback = []
      state.observation = null
      return progress(input, state, 'Requirement accepted: ' + requirement.id)
    }
    state.feedback = [{requirement, assessment, observation: state.observation}]
    if (assessment.decision === 'replan') {
      return replan({requirement, assessment, observation: state.observation},
        'A derived obligation needs correction; the candidate is retained.')
    }
    if (assessment.decision === 'blocked') return stop('Requirement review blocked: ' + requirement.id)
    if (assessment.decision === 'revise') {
      state.action = 'implement'
      return progress(input, state, 'A scoped implementation correction is required.', false, ['Requirement rejected: ' + requirement.id])
    }
    if (requirement.kind === 'source') return replan({requirement, assessment, material: evidence.material},
      'Source review needs additional scope; retain the candidate and correct the obligation.')
    return progress(input, state, 'Additional observation is required.', false, ['Evidence is incomplete: ' + requirement.id])
  } catch (error) {
    // Known review/observation failures must not regenerate completed effects.
    // Cancellation and uncertain outcomes retain the machine's own semantics.
    if (error.outcome?.status !== 'failed') throw error
    if (stageCall) {
      state.stageFailure = {...stageCall, outcome: error.outcome, observation: null}
      if (stageCall.receipt.executionId) {
        try {
          const work = await inspect(tools, stageCall.receipt.executionId)
          if (work.executionId !== stageCall.receipt.executionId) throw new Error('Failed-stage inspection returned another execution')
          // This is a receipt inventory, not replacement evidence. Exact inputs,
          // outcomes and nested work remain under the retained execution identity.
          state.stageFailure.observation = {executionId: work.executionId,
            calls: work.calls.filter(call => !['generate', 'classify'].includes(call.name))
              .map(({id, name, status}) => ({id, name, status}))}
        } catch (inspection) {
          if (inspection.outcome && inspection.outcome.status !== 'failed') throw inspection
          state.stageFailure.observationError = inspection.outcome ?? {message: inspection.message}
        }
      }
    }
    if (error.reviewSubject) {
      const refusal = {subject: error.reviewSubject, artifacts: state.artifacts}
      const signature = error.reviewIdentity
      if (state.capacityRefusals?.includes(signature)) return stop('The same complete review still exceeds capacity; the candidate and failed review remain retained.')
      state.capacityRefusals = [...state.capacityRefusals ?? [], signature]
      state.feedback = [{reason: 'review_capacity', plan: state.plan, ...refusal,
        diagnostic: error.outcome.content.error,
        instruction: 'Use the attributed oversized field to repair this exact review phase. For source, reassign complete retained modules to meaningful component scopes. For behavior/integration/visual, separate independently decidable criteria and their complete causal observations; source repartitioning cannot shrink observation.calls. Reuse recorded whole calls and preserve failures and before/after evidence. Keep every original user requirement and every byte of the candidate. Do not regenerate working code, summarize source, truncate evidence or retry the same subject/call set with rewritten report prose. If an indivisible obligation cannot fit, report capability_unavailable.'}]
      state.plan = null
      state.action = 'plan'
      state.observation = null
      return progress(input, state, 'The complete review exceeds capacity; retain the candidate and correct review scope.', false, ['Review capacity requires replanning.'])
    }
    return stop('Development stage unavailable: ' + state.action + '. Recorded failure: ' + JSON.stringify(error.outcome.content) + '. The retained report and receipts remain the starting point. Resolve this stage dependency without treating failed review or observation as proof that implementation must be repeated.')
  }
}
