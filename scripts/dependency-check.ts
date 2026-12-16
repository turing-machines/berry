import {fileURLToPath} from 'node:url'
import {assertDependencies} from './dependencies.ts'

// A Node preload runs before linking application imports, including an SDK
// whose old exports would otherwise fail before the command can diagnose drift.
await assertDependencies(fileURLToPath(new URL('../', import.meta.url)))

const {nodeVersion} = await import('../adapters/computer/node-distribution.ts')
if (process.versions.node !== nodeVersion)
  throw new Error(`Node ${nodeVersion} is required; running ${process.versions.node}. Run mise install --locked and mise exec -- <command>.`)
