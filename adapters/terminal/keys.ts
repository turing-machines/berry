const toApp: Readonly<Record<string, string>> = {
  '\x1b[A': '\x1bOA', '\x1b[B': '\x1bOB', '\x1b[C': '\x1bOC', '\x1b[D': '\x1bOD',
  '\x1b[H': '\x1bOH', '\x1b[1~': '\x1bOH', '\x1b[F': '\x1bOF', '\x1b[4~': '\x1bOF',
}

const toNormal: Readonly<Record<string, string>> = {
  '\x1bOA': '\x1b[A', '\x1bOB': '\x1b[B', '\x1bOC': '\x1b[C', '\x1bOD': '\x1b[D',
  '\x1bOH': '\x1b[H', '\x1bOF': '\x1b[F',
}

// Translate cursor/navigation key sequences to match the guest PTY's DECCKM
// (mode 1, Application Cursor Keys) state. Fullscreen TUIs such as mc, vim and
// htop enable DECCKM and require SS3 (\x1bO*); shells expect CSI (\x1b[*).
export function translateTerminalKey(sequence: string, applicationCursorKeys: boolean): string {
  return (applicationCursorKeys ? toApp[sequence] : toNormal[sequence]) ?? sequence
}

export function hasApplicationCursorKeys(ansi: string | undefined): boolean {
  if (!ansi) return false
  const modes = ansi.match(/(?:\x1b\[\??\d+[hl])+$/)?.[0] ?? ''
  return modes.includes('\x1b[?1h')
}
