// Uppercase environment names retain distinct identities on Windows and POSIX.
export const runtimeSecretName = /^[A-Z_][A-Z0-9_]{0,127}$/

// Pure naming rules shared by runtime admission and universal client forms.
export function validSecretName(name: string): boolean {return /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(name)}
export function secretName(name: string): void {
  if (!validSecretName(name)) throw new Error('Use a secret name starting with a letter and containing letters, numbers, dots, underscores or hyphens')
}
export function credentialName(environment: readonly string[] | undefined, instance: string, pkg: string): string | undefined {
  const name = environment?.[0]
  if (!name) return undefined
  const suggested = name + (instance === pkg ? '' : '_' + instance.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase())
  return validSecretName(suggested) ? suggested : undefined
}
