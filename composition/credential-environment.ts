// The distribution approves these onboarding sources. Package credential fields
// declare how an approved variable can be used; they cannot inspect arbitrary env.
export const credentialEnvironmentKeys = ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'SERPER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'] as const
export function credentialEnvironment(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(credentialEnvironmentKeys.flatMap(name => environment[name] ? [[name, environment[name]!]] : []))
}
