import {setTimeout as delay} from 'node:timers/promises'

// What a review session asks of the review page: run a journey, which the
// page owns, from the session's worktree, wait for it, and reply on a comment.
// Sessions run with an allow rule for this one command
// (evals/dashboard/iteration.ts), so their work with the page is never left
// to an automatic guess about shared resources. A wait ends after nine
// minutes, within a shell call's bound; waiting again continues it.
//
//   node evals/dashboard/page.ts <page> run <scenario>
//   node evals/dashboard/page.ts <page> wait <run>
//   node evals/dashboard/page.ts <page> reply <comment> <fixed|blocked> <text>

const usage = 'Usage: page.ts <page> run <scenario> | wait <run> | reply <comment> <fixed|blocked> <text>'
const [page, action, ...rest] = process.argv.slice(2)
if (!page || !action) throw new Error(usage)

const call = async (path: string, body?: unknown) => {
  const response = await fetch(new URL(path, page), body === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})
  const text = await response.text()
  if (!response.ok) throw new Error(`${path}: ${(JSON.parse(text) as {error?: string}).error ?? text}`)
  return text
}
// Ends 0 when the run ended, and 75 while it still runs.
const wait = async (run: string) => {
  const until = Date.now() + 540000
  for (;;) {
    const state = JSON.parse(await call(`api/launch?run=${encodeURIComponent(run)}`)) as {state: string; status?: string}
    if (state.state === 'finished' || state.state === 'failed') {
      console.log(JSON.stringify({run, ...state}))
      if (state.state === 'failed') console.log((await call(`api/launch-log?run=${encodeURIComponent(run)}`)).split('\n').slice(-30).join('\n'))
      return 0
    }
    if (Date.now() >= until) {
      console.log(JSON.stringify({run, ...state}), `\nStill running; wait again: node ${process.argv[1]} ${page} wait ${run}`)
      return 75
    }
    await delay(Number(process.env.BERRY_PAGE_POLL_MS ?? 15000))
  }
}

if (action === 'run' && rest.length === 1) {
  const {run} = JSON.parse(await call('api/scenarios', {scenario: rest[0], checkout: process.cwd()})) as {run: string}
  console.log(JSON.stringify({run, started: true}))
  process.exitCode = await wait(run)
} else if (action === 'wait' && rest.length === 1) process.exitCode = await wait(rest[0]!)
else if (action === 'reply' && rest.length >= 3) {
  const [ref, resolution, ...words] = rest
  await call('api/comments', {ref, author: 'agent', resolution, text: words.join(' ')})
  console.log(JSON.stringify({replied: ref, resolution}))
} else throw new Error(usage)
