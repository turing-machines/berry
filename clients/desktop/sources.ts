// The shell packages these portable owners without duplicating their source.
// Packaging and architecture inspection consume this same declaration.
export const desktopSources = Object.freeze({
  'credentials.mjs': 'composition/credential-environment.ts',
  'deployment.mjs': 'clients/desktop/deployment.ts',
  'destination.mjs': 'clients/shared/destination.ts',
  'connection.mjs': 'clients/shared/connection.ts',
  'appearance.mjs': 'clients/app/src/ui/tokens.ts',
})
