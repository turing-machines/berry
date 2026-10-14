// The shell packages these portable owners without duplicating their source.
// Packaging and architecture inspection consume this same declaration.
export const desktopSources = Object.freeze({
  'credentials.mjs': 'composition/credential-environment.ts',
  'deployment.mjs': 'clients/desktop/deployment.ts',
  'lifetime.mjs': 'clients/desktop/lifetime.ts',
  'destination.mjs': 'clients/shared/destination.ts',
  'connection.mjs': 'clients/shared/connection.ts',
  'appearance.mjs': 'clients/app/src/ui/tokens.ts',
  'log.mjs': 'utils/log.ts',
  'utf8.mjs': 'utils/utf8.ts',
  'log-queue.mjs': 'adapters/log/queue.ts',
  'node-logging.mjs': 'adapters/log/node.ts',
})
