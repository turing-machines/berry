// The vault stores exact bytes. Human-entered credentials are interpreted by
// their use before they enter custody, including when selecting a saved key.
export type SecretFormat = 'opaque' | 'token' | 'provider-key'

export function environmentSecretFormat(name: string): SecretFormat {
  return /(?:^|_)(?:API_KEY|TOKEN)$/.test(name) ? 'token' : 'opaque'
}

export function secretInput(input: string | undefined, format: SecretFormat): string {
  const value = format === 'opaque' ? input : input?.replace(/\s+/gu, '')
  if (!value || !value.isWellFormed() || value.includes('\0') || Buffer.byteLength(value) > 16384)
    throw new TypeError('Enter a nonempty credential of at most 16384 bytes')
  if (format === 'provider-key' && !/^[A-Za-z0-9._~+/-]+=*$/.test(value))
    throw new TypeError('Paste only the provider API key')
  if (format === 'token' && /[^\x21-\x7e]/.test(value)) throw new TypeError('Paste only the token')
  return value
}
