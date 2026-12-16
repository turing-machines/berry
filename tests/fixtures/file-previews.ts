// Check rendered output: a mounted image or diagram does not prove decoding.
export const filePreviews = {
  'symbol.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="#fa3455"/></svg>',
  'notes.md': '# File preview\n\nExact source 🍓\n\n| Name | Value |\n| --- | --- |\n| File | Original |\n\n```mermaid\nflowchart LR\nA[Original] --> B[Preview]\n```\n',
  'flow.mmd': 'flowchart LR\nA[Original] --> B[Preview]\n',
} as const
