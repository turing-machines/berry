export const globalOptions = {
  help: {type: 'boolean', short: 'h', description: 'Show command help'},
  version: {type: 'boolean', short: 'v', description: 'Show CLI version'},
  json: {type: 'boolean', short: 'j', description: 'Print JSON for scripts'},
} as const
