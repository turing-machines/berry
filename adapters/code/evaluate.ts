import { getQuickJS, Scope, type QuickJSContext } from 'quickjs-emscripten'
import { address, encode } from '../../machine/memory/value.ts'
import type { CodeRuntime } from '../../machine/control/step.ts'

const engine = await getQuickJS()
export const limits = Object.freeze({ bytes: 1024 * 1024, memory: 16 * 1024 * 1024, stack: 512 * 1024, interrupts: 256 })

// Each proposal uses a fresh heap. No host objects, modules, callbacks, clock or
// random source enter guest code; all retained state crosses the JSON boundary.
export const evaluator = Object.freeze({
  version: address({ implementation: 'javascript-v1', engine: 'quickjs-emscripten@0.32.0', limits }),
  compile(source: string) {
    if (Buffer.byteLength(source) > limits.bytes) throw new Error('JavaScript source limit exceeded')
    return input => {
      const { input: value, ...recorded } = input
      const encoded = encode({ ...recorded, ...(value === undefined ? {} : { input: value }) })
      if (Buffer.byteLength(encoded) > limits.bytes) throw new Error('JavaScript input limit exceeded')
      return run(vm => Scope.withScope(scope => {
        vm.unwrapResult(vm.evalCode('delete globalThis.Date; delete Math.random')).dispose()
        const argument = scope.manage(vm.unwrapResult(vm.evalCode(`JSON.parse(${JSON.stringify(encoded)})`)))
        const module = scope.manage(vm.unwrapResult(vm.evalCode(source, 'routine.js', { type: 'module' })))
        const step = scope.manage(vm.getProp(module, 'step'))
        if (vm.typeof(step) !== 'function') throw new Error('JavaScript module must export step(input)')
        const result = scope.manage(vm.unwrapResult(vm.callFunction(step, vm.undefined, argument)))
        // Reuse the machine's exact, lossless JSON admission law in the guest.
        const serializer = scope.manage(vm.unwrapResult(vm.evalCode(`(${encode.toString()})`)))
        const output = scope.manage(vm.unwrapResult(vm.callFunction(serializer, vm.undefined, result)))
        const text = vm.getString(output)
        if (Buffer.byteLength(text) > limits.bytes) throw new Error('JavaScript output limit exceeded')
        return JSON.parse(text)
      }))
    }
  },
} satisfies CodeRuntime)

function run<T>(compute: (vm: QuickJSContext) => T): T {
  const runtime = engine.newRuntime()
  runtime.setMemoryLimit(limits.memory)
  runtime.setMaxStackSize(limits.stack)
  let interrupts = 0
  runtime.setInterruptHandler(() => ++interrupts > limits.interrupts)
  const vm = runtime.newContext()
  try { return compute(vm) }
  finally { vm.dispose(); runtime.dispose() }
}
