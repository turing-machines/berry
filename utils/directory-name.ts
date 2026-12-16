// A name that every supported filesystem accepts for one directory entry:
// no separators, reserved device names or trailing dots and spaces.
export function directoryName(name: string): void {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[<>"\\/:|?*\x00-\x1f]/.test(name)
    || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name)
    || /[. ]$/.test(name) || Buffer.byteLength(name) > 255 || !name.isWellFormed()) throw new Error('Invalid directory entry name')
}

// Lookup uses the portable spelling. Published names keep their original bytes.
export function directoryKey(path: string): string {return path.normalize('NFC').toLowerCase()}
