// Deterministic BM25 ranking with Unicode word tokenization (matches utils/lexical.ts).
const lexicalTokens = text => text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []

function lexicalDocument(text) {
  const words = lexicalTokens(text)
  const counts = new Map()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  return {length: words.length, counts}
}

function lexicalScore(document, terms, statistics) {
  const average = statistics.tokens / (statistics.documents || 1)
  return terms.reduce((score, term) => {
    const count = document.counts.get(term) ?? 0
    const frequency = statistics.frequency.get(term) ?? 0
    return score + (count
      ? Math.log(1 + (statistics.documents - frequency + 0.5) / (frequency + 0.5))
        * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * document.length / average))
      : 0)
  }, 0)
}

function lexicalScores(query, texts) {
  const documents = texts.map(lexicalDocument)
  const terms = [...new Set(lexicalTokens(query))]
  const statistics = {
    documents: documents.length,
    tokens: documents.reduce((n, document) => n + document.length, 0),
    frequency: new Map(terms.map(term => [term, documents.filter(document => document.counts.has(term)).length])),
  }
  return documents.map(document => lexicalScore(document, terms, statistics))
}

function ranked(documents, query) {
  return lexicalScores(query, documents)
    .map((score, index) => ({index, score}))
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.index)
}

// Built-in 2WikiMultiHopQA example (gold: "Varakatnam") so `berry run bench/compound-ai/agent` works out of the box.
const DEMO_TASK = {
  prompt: 'Which film has the director who died later, The Monkey Talks or Varakatnam?',
  documents: [
    'Drew Esocoff\nDrew Esocoff (born c. 1957) is an American television sports director, who as of 2006 has been the director of NBC Sunday Night Football.',
    'The Monkey King 3\nThe Monkey King 3 is a 2018 Chinese fantasy film based on the classic novel "Journey to the West" by Wu Cheng\'en. Directed by Cheang Pou-soi, it stars Aaron Kwok, Feng Shaofeng, and Zhao Liying.',
    'The Monkey Talks\nThe Monkey Talks is a 1927 American silent drama film directed by Raoul Walsh and written by Malcolm Stuart Boylan and Elizabeth Pickett Chevalier. Released February 20, 1927, by Fox Film Corporation.',
    'Ben Palmer\nBen Palmer is a British film and television director known for directing "Bo\' Selecta" and "The Inbetweeners".',
    'N. T. Rama Rao\nNandamuri Taraka Rama Rao (28 May 1923 – 18 January 1996), popularly known as NTR, was an Indian actor, producer, director, and politician who received National Film Awards including for directing "Varakatnam" (1970).',
    'Varakatnam\nVarakatnam is a 1969 Indian Telugu-language drama film produced by N. Trivikrama Rao and directed by his older brother N. T. Rama Rao. It won the National Film Award for Best Feature Film in Telugu.',
    'Raoul Walsh\nRaoul A. Walsh (March 11, 1887 – December 31, 1980) was an American film director, actor, and founding member of the Academy of Motion Picture Arts and Sciences (AMPAS).',
    'Tom Gunderson\nTom Gunderson is an American animal trainer known for providing animals for film and television productions, including Crystal the Monkey.',
  ],
}

async function invoke(ctx, binding, input) {
  const result = await (await ctx.call(binding, input)).wait()
  if (result.status !== 'completed') {
    throw new Error(`${binding} ${result.status} ${JSON.stringify(result.value)?.slice(0, 400)}`)
  }
  return result.value
}

async function generate(ctx, slot, operation, data) {
  const value = await invoke(ctx, slot, {operation, ...data})
  if (typeof value !== 'string') throw new Error(`Expected string output from ${slot}`)
  return value.trim()
}

async function classify(ctx, state, questions) {
  return (await invoke(ctx, 'decide', {state, questions})).answers
}

function answerWith(ctx, slot, prompt, passages) {
  return generate(
    ctx,
    slot,
    'Answer the question using only the provided passages. Return ONLY the concise final answer (e.g., an entity name, date, number, or yes/no) with no explanation or punctuation.',
    {question: prompt, passages},
  )
}

function nextQuery(ctx, slot, prompt, passages) {
  return generate(
    ctx,
    slot,
    'Write one short keyword search query for the single most important missing fact needed to answer the question. Return ONLY the search query.',
    {question: prompt, passages},
  )
}

// Single-call monolithic controller: decide STOP or propose the next query in one generation.
function stopOrNextQuery(ctx, slot, prompt, passages) {
  return generate(
    ctx,
    slot,
    'Inspect the question and passages. If all facts needed to answer the question with certainty are already present, return ONLY the word STOP. Otherwise return ONLY one short keyword search query for the single most important missing fact.',
    {question: prompt, passages},
  )
}

async function checkSufficiency(ctx, prompt, passages) {
  const answers = await classify(ctx, {question: prompt, passages}, {
    sufficient: {
      type: 'noul',
      instructions: 'Do the retrieved passages contain all the facts and linking bridge entities required to answer the question with certainty?',
    },
  })
  return answers.sufficient
}

// Speculative one-call fan-out: evaluate three orthogonal verification predicates in one System 1 pass.
async function verifyDraft(ctx, prompt, passages, draft) {
  const answers = await classify(ctx, {question: prompt, passages, proposedAnswer: draft}, {
    evidenceComplete: {
      type: 'noul',
      instructions: 'Do the retrieved passages contain all facts and bridge links needed to answer the question completely without guessing?',
    },
    answerGrounded: {
      type: 'noul',
      instructions: 'Is proposedAnswer accurately and unambiguously supported by the retrieved passages, with no contradiction, confusion between entities, or hallucination?',
    },
    answerDirect: {
      type: 'noul',
      instructions: 'Does proposedAnswer directly and concisely provide the exact entity, date, number, or yes/no requested by the question?',
    },
  })
  const evidenceComplete = Number(answers.evidenceComplete?.noul ?? 0)
  const answerGrounded = Number(answers.answerGrounded?.noul ?? 0)
  const answerDirect = Number(answers.answerDirect?.noul ?? 0)
  const confidence = Math.min(evidenceComplete, answerGrounded, answerDirect)
  return {evidenceComplete, answerGrounded, answerDirect, confidence}
}

async function retrieveLoop(ctx, documents, prompt, options) {
  const {slot, limit, mode, stopThreshold, found = [], trace = []} = options
  const passages = () => found.map(i => documents[i])
  const pickNext = query => {
    const order = ranked(documents, query)
    const id = order.find(i => !found.includes(i))
    if (id === undefined) return false
    found.push(id)
    trace.push({phase: slot, query, id})
    return true
  }

  // Step 0 (if starting fresh): retrieve top passage using the question itself (0 LLM calls).
  if (found.length === 0) {
    pickNext(prompt)
  }

  while (trace.length < limit && found.length < documents.length) {
    let query
    if (mode === 'jev-stop') {
      const decision = await checkSufficiency(ctx, prompt, passages())
      trace[trace.length - 1].stopNoul = decision.noul
      if (decision.noul >= stopThreshold) break
      query = await nextQuery(ctx, slot, prompt, passages())
    } else if (mode === 'self-stop') {
      const reply = await stopOrNextQuery(ctx, slot, prompt, passages())
      trace[trace.length - 1].controller = reply
      if (/^stop\b/i.test(reply)) break
      query = reply
    } else {
      query = await nextQuery(ctx, slot, prompt, passages())
    }
    const added = pickNext(query)
    if (!added) break
  }

  return {found, trace}
}

async function runCascadeStudy(ctx, input) {
  const {arm, task: {prompt, documents}, limit = 10, stopThreshold = 0.5, escalationThreshold = 0.7} = input
  const maxSteps = Math.min(limit, documents.length)

  if (arm === 'fast-fixed') {
    const {found, trace} = await retrieveLoop(ctx, documents, prompt, {slot: 'fast', limit: maxSteps, mode: 'fixed', stopThreshold})
    const answer = await answerWith(ctx, 'fast', prompt, found.map(i => documents[i]))
    return {answer, steps: trace.length, selected: found, escalated: 'none', trace}
  }

  if (arm === 'fast-self-stop') {
    const {found, trace} = await retrieveLoop(ctx, documents, prompt, {slot: 'fast', limit: maxSteps, mode: 'self-stop', stopThreshold})
    const answer = await answerWith(ctx, 'fast', prompt, found.map(i => documents[i]))
    return {answer, steps: trace.length, selected: found, escalated: 'none', trace}
  }

  if (arm === 'frontier-self-stop') {
    const {found, trace} = await retrieveLoop(ctx, documents, prompt, {slot: 'frontier', limit: maxSteps, mode: 'self-stop', stopThreshold})
    const answer = await answerWith(ctx, 'frontier', prompt, found.map(i => documents[i]))
    return {answer, steps: trace.length, selected: found, escalated: 'none', trace}
  }

  if (arm === 'fast-jev-stop') {
    const {found, trace} = await retrieveLoop(ctx, documents, prompt, {slot: 'fast', limit: maxSteps, mode: 'jev-stop', stopThreshold})
    const passages = found.map(i => documents[i])
    const answer = await answerWith(ctx, 'fast', prompt, passages)
    const verification = await verifyDraft(ctx, prompt, passages, answer)
    return {answer, steps: trace.length, selected: found, escalated: 'none', verification, trace}
  }

  if (arm === 'cascade') {
    const fastCap = Math.min(input.fastMaxSteps ?? 5, maxSteps)
    const {found, trace} = await retrieveLoop(ctx, documents, prompt, {slot: 'fast', limit: fastCap, mode: 'jev-stop', stopThreshold})
    const fastSteps = trace.length
    const lastStopNoul = trace.at(-1)?.stopNoul ?? 0

    // Early System 1 handoff: if fast retrieval hit its cap without reaching Jev sufficiency,
    // immediately warm-start frontier retrieval instead of burning late fast steps on distractors.
    if (lastStopNoul < stopThreshold && trace.length < maxSteps && found.length < documents.length) {
      await retrieveLoop(ctx, documents, prompt, {slot: 'frontier', limit: maxSteps, mode: 'self-stop', stopThreshold, found, trace})
      const answer = await answerWith(ctx, 'frontier', prompt, found.map(i => documents[i]))
      return {
        answer,
        draft: null,
        steps: trace.length,
        fastSteps,
        selected: found,
        escalated: 'retrieve-early',
        verification: {evidenceComplete: lastStopNoul, answerGrounded: null, answerDirect: null, confidence: lastStopNoul},
        trace,
      }
    }

    const fastPassages = found.map(i => documents[i])
    const draft = await answerWith(ctx, 'fast', prompt, fastPassages)
    const verification = await verifyDraft(ctx, prompt, fastPassages, draft)

    if (verification.confidence >= escalationThreshold) {
      return {answer: draft, draft, steps: trace.length, fastSteps, selected: found, escalated: 'none', verification, trace}
    }

    // Two-way semantic escalation from Jev's multi-predicate verification fan-out:
    // 1) Evidence already complete -> escalate synthesis only (1 frontier call).
    // 2) Evidence incomplete -> warm-start frontier retrieval from gathered passages, then synthesize.
    if (verification.evidenceComplete >= escalationThreshold || trace.length >= maxSteps || found.length >= documents.length) {
      const answer = await answerWith(ctx, 'frontier', prompt, fastPassages)
      return {answer, draft, steps: trace.length, fastSteps, selected: found, escalated: 'synthesize', verification, trace}
    }

    await retrieveLoop(ctx, documents, prompt, {slot: 'frontier', limit: maxSteps, mode: 'self-stop', stopThreshold, found, trace})
    const answer = await answerWith(ctx, 'frontier', prompt, found.map(i => documents[i]))
    return {answer, draft, steps: trace.length, fastSteps, selected: found, escalated: 'retrieve', verification, trace}
  }

  throw new Error(`Unknown cascade arm: ${arm}`)
}

async function batchFilter(ctx, prompt, documents, filterThreshold) {
  const ids = documents.map((_, i) => i)
  const state = {question: prompt, documents: Object.fromEntries(ids.map(i => [String(i), documents[i]]))}
  const questions = Object.fromEntries(ids.map(i => [
    `doc${i}`,
    {type: 'noul', instructions: `Does document ${i} contain facts or bridge entities useful for answering the question?`},
  ]))
  const answers = await classify(ctx, state, questions)
  const scores = ids.map(i => Number(answers[`doc${i}`]?.noul ?? 0))
  const selected = ids.filter(i => scores[i] >= filterThreshold)
  return {scores, selected, passages: selected.length ? selected.map(i => documents[i]) : documents, fallbackToAll: selected.length === 0}
}

async function runFilterStudy(ctx, input) {
  const {arm, task: {prompt, documents}, filterThreshold = 0.5, escalationThreshold = 0.7} = input
  const ids = documents.map((_, i) => i)

  if (arm === 'filter-all') {
    const answer = await answerWith(ctx, 'fast', prompt, documents)
    return {answer, steps: 0, selected: ids, escalated: 'none', scores: null}
  }

  if (arm === 'frontier-all') {
    const answer = await answerWith(ctx, 'frontier', prompt, documents)
    return {answer, steps: 0, selected: ids, escalated: 'none', scores: null}
  }

  if (arm === 'filter-batch') {
    const {scores, selected, passages, fallbackToAll} = await batchFilter(ctx, prompt, documents, filterThreshold)
    const answer = await answerWith(ctx, 'fast', prompt, passages)
    return {answer, steps: 1, selected, escalated: 'none', scores, fallbackToAll}
  }

  if (arm === 'filter-cascade') {
    const {scores, selected, passages, fallbackToAll} = await batchFilter(ctx, prompt, documents, filterThreshold)
    const draft = await answerWith(ctx, 'fast', prompt, passages)
    const verification = await verifyDraft(ctx, prompt, passages, draft)
    if (verification.confidence >= escalationThreshold) {
      return {answer: draft, draft, steps: 1, selected, escalated: 'none', verification, scores, fallbackToAll}
    }
    // If filtered evidence is complete, escalate frontier on filtered passages (saving 60-80% input tokens).
    // If filter dropped a needed bridge document (evidenceComplete < tau), recover on all documents.
    const useAll = verification.evidenceComplete < escalationThreshold
    const answer = await answerWith(ctx, 'frontier', prompt, useAll ? documents : passages)
    return {
      answer,
      draft,
      steps: 1,
      selected: useAll ? ids : selected,
      escalated: useAll ? 'retrieve' : 'synthesize',
      verification,
      scores,
      fallbackToAll,
    }
  }

  if (arm === 'filter-each') {
    // Honest negative control: isolated per-document classification loses cross-document bridge visibility.
    const scores = []
    for (const i of ids) {
      const answers = await classify(ctx, {question: prompt, document: documents[i]}, {
        relevant: {type: 'noul', instructions: 'Does this document contain facts useful for answering the question?'},
      })
      scores.push(Number(answers.relevant?.noul ?? 0))
    }
    const selected = ids.filter(i => scores[i] >= filterThreshold)
    const answer = await answerWith(ctx, 'fast', prompt, selected.length ? selected.map(i => documents[i]) : documents)
    return {answer, steps: ids.length, selected, escalated: 'none', scores, fallbackToAll: selected.length === 0}
  }

  throw new Error(`Unknown filter arm: ${arm}`)
}

function normalizeInput(raw) {
  if (!raw || typeof raw !== 'object') {
    return {study: 'cascade', arm: 'cascade', task: DEMO_TASK}
  }
  if (!raw.study && typeof raw.prompt === 'string' && Array.isArray(raw.documents)) {
    return {study: 'cascade', arm: raw.arm ?? 'cascade', task: {prompt: raw.prompt, documents: raw.documents}, ...raw}
  }
  return {
    study: raw.study ?? 'cascade',
    arm: raw.arm ?? (raw.study === 'filter' ? 'filter-cascade' : 'cascade'),
    task: raw.task ?? DEMO_TASK,
    ...raw,
  }
}

export async function run(rawInput, ctx) {
  const input = normalizeInput(rawInput)
  if (input.study === 'cascade') return runCascadeStudy(ctx, input)
  if (input.study === 'filter') return runFilterStudy(ctx, input)
  throw new Error(`Unknown study: ${input.study}`)
}
