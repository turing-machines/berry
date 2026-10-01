import {resolve} from 'node:path'

// Keep the documented command on the common runner; no second product lifecycle.
process.argv = [process.argv[0]!, process.argv[1]!, 'run', 'evals/scenarios/development-desktop.ts',
  '--desktop', process.env.BERRY_DESKTOP_DIRECTORY ?? resolve('clients/desktop/release/win-unpacked'), '--repetitions', process.argv[2] ?? '5',
  ...(process.env.BERRY_WINDOWS_NODE ? ['--windows-node', process.env.BERRY_WINDOWS_NODE] : [])]
await import('./eval.ts')
