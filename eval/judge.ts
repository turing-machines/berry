import { OpenRouterProvider } from '../adapters/openrouter.ts'
import { foldImage } from '../core/image.ts'
import type { Machine } from '../core/machine.ts'
import type { Tape } from '../core/tape.ts'

/**
 * The quality judge — the first stone of semantic error correction. The
 * machine's witnesses and the eval's checks guard the LAWS (mail paid,
 * deliveries once, closings signed); none of them can tell a good bridge
 * from a barely-alive one. The judge reads the finished tape's evidence —
 * the substantial replies, the table, what still runs — and grades the
 * WORK against a rubric, as a model reading a record, exactly the way a
 * reviewer would. Configure the judging model with BERRY_JUDGE (defaults
 * to the session model — self-grading, honestly labeled as such).
 */

export type Verdict = { score: number; reasons: string; model: string }

export async function judge(machine: Machine, tape: Tape, rubric: string): Promise<Verdict> {
  const saved = process.env.BERRY_MODEL
  if (process.env.BERRY_JUDGE) process.env.BERRY_MODEL = process.env.BERRY_JUDGE
  const model = new OpenRouterProvider()
  process.env.BERRY_MODEL = saved

  // The evidence, read off the tape the way any projection reads it:
  // the longest replies (the work's own account), the table it built,
  // the lines still running. Addresses stay out — the judge grades
  // substance, not bookkeeping.
  const replies = tape.blocks
    .filter((b) => b.type === 'assistant' && b.by === 'berry')
    .map((b) => String(b.payload))
    .sort((a, b) => b.length - a.length)
    .slice(0, 4)
  const tools = Object.keys(foldImage(tape, machine.root.tip).tools).join(', ')
  const procs = machine.procs.join(', ') || '(none)'

  const { text } = await model.complete({
    system:
      'You are a strict, terse quality judge. You read the evidence of finished work and grade it ' +
      'against the rubric. Reply with EXACTLY one JSON object: {"score": 1-5, "reasons": "one or two sentences"}. ' +
      'Score 5 = fully meets the rubric, 3 = works with real gaps, 1 = does not do the job. ' +
      'Judge substance, never style. Never invent evidence.',
    tools: [],
    messages: [
      {
        role: 'user',
        text:
          `RUBRIC:\n${rubric}\n\nEVIDENCE\ntools in the table: ${tools}\nprocesses alive: ${procs}\n\n` +
          `the work's own account (longest replies):\n${replies.map((r, i) => `--- reply ${i + 1} ---\n${r.slice(0, 1_500)}`).join('\n')}`,
      },
    ],
  })

  try {
    const m = text.match(/\{[^]*\}/)
    const parsed = JSON.parse(m ? m[0] : text) as { score?: unknown; reasons?: unknown }
    const score = Math.min(5, Math.max(1, Number(parsed.score) || 0))
    return { score, reasons: String(parsed.reasons ?? ''), model: model.id }
  } catch {
    return { score: 0, reasons: `unparseable verdict: ${text.slice(0, 120)}`, model: model.id }
  }
}
