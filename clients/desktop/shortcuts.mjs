// Fixed native formats, not shell scripts. The destination codec owns the URL.
export function shortcutContent(platform, executable, link) {
  if (platform === 'darwin') {
    const xml = link.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
    return `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>URL</key><string>${xml}</string></dict></plist>\n`
  }
  if (platform === 'linux') {
    if (/[\r\n\0]/.test(executable + link)) throw new Error('Invalid shortcut argument')
    const quote = value => '"' + value.replaceAll('%', '%%').replace(/[\\"`$]/g, '\\$&') + '"'
    return `[Desktop Entry]\nType=Application\nName=Berry agent\nExec=${quote(executable)} ${quote(link)}\nTerminal=false\n`
  }
  throw new Error('Unsupported shortcut format')
}
