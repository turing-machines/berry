export const presentationCode = Array.from({length: 48}, (_, i) => `export const value${i + 1} = "Berry 🍓 ${i + 1}"`).join('\n') + '\n'
export const presentationAnswer = 'Live final answer.\n\n```typescript\n' + presentationCode + '```\n\n'
  + Array.from({length: 32}, (_, i) => `Paragraph ${i + 1}. The shared conversation presents readable results, original code and file changes without losing the complete answer.`).join('\n\n')
  + '\n\nFinal retained paragraph.'
export const presentationBefore = Array.from({length: 60}, (_, i) => `line ${i + 1}`).join('\n') + '\n'
export const presentationAfter = presentationBefore.replace('line 30\n', 'updated line 30\nextra line\n')
export const presentationTerminal = '```sh\n' + Array.from({length: 36}, (_, i) => `check ${i + 1}: passed`).join('\n') + '\n```'
