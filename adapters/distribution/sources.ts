// Shared source inputs for runtime packaging and isolated source execution.
export const runtimeSources = ['runtime', 'server', 'adapters', 'packages', 'utils', 'host',
  'sdk/python/berry/routes.json', 'sdk/python/berry/observations.json', 'distribution.yaml', 'mise.lock'] as const

// Dependencies are installed from their locks; native helpers are built for the target.
export function runtimeInput(path: string): boolean {
  const name = path.replaceAll('\\', '/')
  return !name.split('/').includes('node_modules') && !name.endsWith('.test.ts')
    && !['adapters/computer/runtime', 'adapters/audio/runtime', 'adapters/acp/bridges/dist'].some(root => name === root || name.startsWith(root + '/'))
}
