// What a Berry child keeps of its parent's Node options. Module preloads
// (explicit --import and --require hooks) go to every child process and worker
// that runs Berry code, so it resolves modules as its parent does; inspector
// and other process-only flags never do.
export function modulePreloads(execArgv: readonly string[]): string[] {
  return execArgv.flatMap((arg, index, args) =>
    arg === '--import' || arg === '--require' ? [arg, args[index + 1]!]
    : arg.startsWith('--import=') || arg.startsWith('--require=') ? [arg] : [])
}

// The parent's heap limit, for a child process that shares its workload. A
// worker thread takes resourceLimits instead: it refuses V8 flags.
export function heapLimit(execArgv: readonly string[]): string[] {
  return execArgv.flatMap((arg, index, args) =>
    arg === '--max-old-space-size' ? [arg, args[index + 1]!] : arg.startsWith('--max-old-space-size=') ? [arg] : [])
}
