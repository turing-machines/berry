/**
 * The provider driver (openrouter.ts): a provably mangled completion is
 * wire weather, never a reply. The mangled-completion tape: minimax-m3's
 * native tool-call delimiters leaked into content around a hallucinated
 * widget schema, the garbage landed as the line's final reply on the
 * eternal tape, the turn ended on it, and the session died staring at
 * it. Two structural proofs retry as weather — the finish reason
 * claiming a tool call that never arrived (the provider's own
 * confession), and a family glitch marker no honest text contains — and
 * the token-limit truncation before any call still faults with its
 * mend. Run by tests/run.ts, standalone with `node tests/provider.ts`.
 */
import assert from 'node:assert/strict'

process.env.OPENROUTER_API_KEY = 'witness-key'
process.env.BERRY_MODEL = 'minimax/minimax-m3'
const { OpenRouterProvider } = await import('../adapters/openrouter.ts')

const ctx = { system: 'You are the root.', tools: [], messages: [] }

const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

const sound = {
  choices: [{ finish_reason: 'stop', message: { content: 'a sound reply', tool_calls: [] } }],
}

/** A scripted wire: each call serves the next canned response. */
const wire = (bodies: unknown[]) => {
  let served = 0
  globalThis.fetch = async () => {
    assert.ok(served < bodies.length, 'the wire is asked no more than the script expects')
    return reply(bodies[served++])
  }
  return () => served
}

// ── the provider's confession: a claimed call that never arrived ────────────
{
  const served = wire([
    { choices: [{ finish_reason: 'tool_calls', message: { content: 'calling now' } }] },
    sound,
  ])
  const out = await new OpenRouterProvider().complete(ctx)
  assert.equal(served(), 2, 'the confessed mangle was retried, not landed')
  assert.equal(out.text, 'a sound reply', 'the resample is what lands')
  assert.equal(out.calls.length, 0)
}

// ── the family glitch marker: native markup standing in the content ─────────
{
  const served = wire([
    {
      choices: [
        {
          finish_reason: 'stop',
          message: { content: '{"bootstrap": {}}\n};]<]minimax[>[</content>]<]minimax[>[</invoke>' },
        },
      ],
    },
    sound,
  ])
  const out = await new OpenRouterProvider().complete(ctx)
  assert.equal(served(), 2, 'the leaked markup was retried, not landed as a reply')
  assert.equal(out.text, 'a sound reply', 'the eternal tape never meets the breakage')
}

// ── an honest text mentioning tools is NO glitch: the marker is the proof ───
{
  const served = wire([
    {
      choices: [
        {
          finish_reason: 'stop',
          message: { content: 'the tool_calls array pairs each call with its result' },
        },
      ],
    },
  ])
  const out = await new OpenRouterProvider().complete(ctx)
  assert.equal(served(), 1, 'honest words about tools pass on the first wire call')
  assert.match(out.text, /tool_calls array/, 'the reply lands as said')
}

// ── the token-limit truncation before any call still faults with its mend ───
{
  wire([{ choices: [{ finish_reason: 'length', message: { content: 'a long preamble…' } }] }])
  await assert.rejects(
    () => new OpenRouterProvider().complete(ctx),
    /truncated at the token limit before any tool call — raise max_tokens/,
    'the truncation names its mend, never reads as laziness',
  )
}
