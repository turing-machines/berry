import { newQuickJSWASMModule, newVariant, RELEASE_SYNC, Scope, type QuickJSContext } from 'quickjs-emscripten'
import { immutable, digest } from '../../machine/memory/value.ts'
import {jsonCodec} from '../../machine/memory/json.ts'
import { moduleName, type CodeRuntime, type CodeOptions } from '../../machine/code.ts'
import { limits, version, microtasks, arena, validateSource } from './limits.ts'
import { replay } from './replay.ts'
import { callReceipt } from '../../machine/control/call.ts'
import { encodeInput } from './input.ts'

// quickjs-emscripten 0.32 caches the job context pointer in a typed-array view.
// Growing WASM memory during a job detaches that view and leaks a second context.
// Reserve the bounded guest heap plus allocator/engine space before executing jobs.
const engine = await newQuickJSWASMModule(newVariant(RELEASE_SYNC, {
  wasmMemory: new WebAssembly.Memory({initial: arena / 65536, maximum: arena / 65536}),
}))

// Each proposal uses a fresh heap and captured modules. Host capabilities, clock
// and randomness stay unavailable; retained facts cross the JSON boundary.
export const evaluator = Object.freeze({
  version,
  compile(source: string, options: CodeOptions = {}) {
    const execute = compileReplay(source, options)
    return async input => execute(await encodeInput(input))
  },
} satisfies CodeRuntime)

export function compileReplay(source: string, options: CodeOptions = {}) {
  options = immutable(options)
  validateSource(source,options)
  return (encoded: string) => {
    if (Buffer.byteLength(encoded) > limits.bytes) throw new Error('JavaScript input limit exceeded')
    return run(vm => Scope.withScope(scope => {
      vm.runtime.setModuleLoader(name => {
        const code = options.modules?.[name]
        if (code === undefined) throw new Error('Module is not packaged: ' + name)
        return code
      }, (base, name) => moduleName(name, base))
      vm.unwrapResult(vm.evalCode('delete globalThis.Date; delete Math.random')).dispose()
      // Reuse the machine's exact, lossless JSON admission law in the guest.
      // Parsing owns and freezes retained operands once. Copies exposed to
      // authored code remain mutable; repeated replay uses the codec's owned
      // snapshot fast path instead of revalidating the complete history.
      const codec = scope.manage(vm.unwrapResult(vm.evalCode(`(${jsonCodec.toString()})()`)))
      const parser = scope.manage(vm.getProp(codec, 'parse'))
      const serializer = scope.manage(vm.getProp(codec, 'encode'))
      const parse = (text: string) => scope.manage(vm.unwrapResult(vm.callFunction(parser, vm.undefined, scope.manage(vm.newString(text)))))
      const argument = parse(encoded)
      // Pure identity callback only; no guest-selected host operation or IO.
      const hash = scope.manage(vm.newFunction('digest', value => vm.newString(digest(vm.getString(value)))))
      const factory = scope.manage(vm.unwrapResult(vm.evalCode(`(${replay.toString()})`)))
      const receipt = scope.manage(vm.unwrapResult(vm.evalCode(`(${callReceipt.toString()})`)))
      const names = parse(JSON.stringify({tools: options.tools ?? [], port: options.port, continuation: options.continuation, catalog:options.catalog}))
      const module = scope.manage(vm.unwrapResult(vm.evalCode(source, options.module ?? 'routine.js', { type: 'module' })))
      const main = scope.manage(vm.getProp(module, 'default'))
      if (vm.typeof(main) !== 'function') throw new Error('JavaScript module must export a default function')
      const session = scope.manage(vm.unwrapResult(vm.callFunction(factory, vm.undefined, argument, names, serializer, hash, receipt)))
      const invoke = (name: string, ...args: Parameters<typeof vm.callFunction>[2][]) => {
        const fn = scope.manage(vm.getProp(session, name))
        return scope.manage(vm.unwrapResult(vm.callFunction(fn, vm.undefined, ...args)))
      }
      let jobs = 0
      const drain = () => {
        while (vm.runtime.hasPendingJob()) {
          if (++jobs > microtasks) throw new Error('JavaScript microtask limit exceeded')
          vm.unwrapResult(vm.runtime.executePendingJobs(1))
        }
      }
      invoke('start', main)
      drain()
      const order = scope.manage(vm.getProp(session, 'order'))
      for (const event of vm.dump(order) as unknown[]) {
        invoke('settle', scope.manage(vm.unwrapResult(vm.evalCode('(' + JSON.stringify(event) + ')'))))
        drain()
      }
      while (vm.dump(invoke('deliver'))) drain()
      const result = invoke('finish')
      const output = scope.manage(vm.unwrapResult(vm.callFunction(serializer, vm.undefined, result)))
      const text = vm.getString(output)
      if (Buffer.byteLength(text) > limits.bytes) throw new Error('JavaScript output limit exceeded')
      return JSON.parse(text)
    }))
  }
}

// One fresh guest runtime under the shared limits; the caller owns its protocol.
export function run<T>(compute: (vm: QuickJSContext) => T): T {
  const runtime = engine.newRuntime()
  runtime.setMemoryLimit(limits.memory)
  runtime.setMaxStackSize(limits.stack)
  let interrupts = 0
  runtime.setInterruptHandler(() => ++interrupts > limits.interrupts)
  const vm = runtime.newContext()
  try { return compute(vm) }
  finally { vm.dispose(); runtime.dispose() }
}
