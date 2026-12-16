// Credential material is read at the point of use. The opaque revision can
// participate in an accepted binding without exposing the value.
export type CredentialAccess = Readonly<{revision: string; destination: string; read(destination: string, signal: AbortSignal): Promise<string>}>
export type CredentialSource = Readonly<Record<string, string | CredentialAccess | undefined>>

export function credentialFor(source: CredentialSource, name: string, destination: string) {
  const key = source[name]
  return typeof key === 'object' && key.destination !== destination ? undefined : key
}
