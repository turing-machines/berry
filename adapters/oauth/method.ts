export type OAuthMethod = Readonly<{clientId?: string; scopes: readonly string[]}>
// An imported grant keeps the public client and scopes of its named method.
export type OAuthImportMethod = OAuthMethod & Readonly<{id: string; clientId: string; label: string; description: string}>
