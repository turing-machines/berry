import {Scope} from 'quickjs-emscripten'
import {run} from './evaluate.ts'
import {limits, microtasks} from './limits.ts'

// One recorded page operation: the request the script issued and its answer.
export type Operation = Readonly<{request: string; value?: unknown; error?: string}>
export type Round = Readonly<{issued: readonly string[]; outcome?: Readonly<{value: unknown}> | Readonly<{error: string}>}>

// Evaluated inside the guest. The script's page is the Playwright API as data:
// an operation is its chain of members from the page. A recorded operation
// answers from its record; a new one is reported and never settles in this
// replay, so the next replay continues past it once its answer is recorded.
export function pageGuest(script: (page: unknown) => unknown, recorded: readonly Operation[]) {
  type Step = {name: string; args?: unknown[]}
  const issued: string[] = [], chains = new WeakMap<object, readonly Step[]>()
  let outcome: {value: unknown} | {error: string} | undefined
  const encode = (value: unknown): unknown => typeof value === 'function'
    ? chains.has(value) ? {$chain: chains.get(value)} : {$function: String(value)}
    : Array.isArray(value) ? value.map(encode)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, encode(child)])) : value
  const decode = (value: unknown): unknown => Array.isArray(value) ? value.map(decode)
    : value && typeof value === 'object' ? '$chain' in value ? member((value as {$chain: Step[]}).$chain, true)
      : Object.fromEntries(Object.entries(value).map(([key, child]) => [key, decode(child)])) : value
  // An operation is awaited; the page and a returned page object are values,
  // or awaiting their result would perform the operation that produced them again.
  function member(chain: readonly Step[], settled = false): unknown {
    const proxy = new Proxy(function () {}, {
      get(_, name) {
        if (name === 'then') return chain.length && !settled ? (ok: (value: unknown) => unknown, fail: (error: unknown) => unknown) => perform(chain).then(ok, fail) : undefined
        if (typeof name === 'symbol') return undefined
        return member([...chain, {name}])
      },
      apply(_, __, args) {
        const last = chain[chain.length - 1]
        if (!last || last.args) throw new TypeError('Only page methods can be called')
        return member([...chain.slice(0, -1), {name: last.name, args: args.map(encode)}])
      },
    })
    chains.set(proxy, chain)
    return proxy
  }
  function perform(chain: readonly Step[]): Promise<unknown> {
    const request = JSON.stringify(chain), index = issued.length
    issued.push(request)
    const record = recorded[index]
    if (!record) return new Promise(() => {})
    if (record.request !== request) return Promise.reject(new Error('The script issued different page operations when replayed, at operation ' + (index + 1)))
    return record.error !== undefined ? Promise.reject(new Error(record.error)) : Promise.resolve(decode(record.value))
  }
  Promise.resolve().then(() => script(member([], true))).then(value => {outcome = {value: encode(value)}},
    error => {outcome = {error: String(error && (error as Error).message || error)}})
  return () => JSON.stringify({issued: issued.slice(recorded.length), ...(outcome ? {outcome} : {})})
}

// Replays a page script once from the start in a fresh guest with no host
// capability, clock or randomness, and reports its new operations or outcome.
export function replayScript(code: string, recorded: readonly Operation[]): Round {
  if (Buffer.byteLength(code) > limits.source) throw new Error('JavaScript source limit exceeded')
  const records = JSON.stringify(recorded)
  if (Buffer.byteLength(records) > limits.bytes) throw new Error('The script\'s recorded page operations exceed the JavaScript input limit')
  return run(vm => Scope.withScope(scope => {
    vm.unwrapResult(vm.evalCode('delete globalThis.Date; delete Math.random')).dispose()
    const guest = scope.manage(vm.unwrapResult(vm.evalCode(`(${pageGuest.toString()})`)))
    const script = scope.manage(vm.unwrapResult(vm.evalCode(`(${code}\n)`, 'script.js')))
    if (vm.typeof(script) !== 'function') throw new Error('The script must be a function such as async page => { ... }')
    const answers = scope.manage(vm.unwrapResult(vm.evalCode(`(${records})`)))
    const read = scope.manage(vm.unwrapResult(vm.callFunction(guest, vm.undefined, script, answers)))
    for (let jobs = 0; vm.runtime.hasPendingJob(); jobs++) {
      if (jobs > microtasks) throw new Error('JavaScript microtask limit exceeded')
      vm.unwrapResult(vm.runtime.executePendingJobs(1))
    }
    return JSON.parse(vm.getString(scope.manage(vm.unwrapResult(vm.callFunction(read, vm.undefined))))) as Round
  }))
}
