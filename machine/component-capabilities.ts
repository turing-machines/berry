// One public projection for admission, change impact and client permissions.
// Host packages may declare an installation-relative name with the exact {id}.
// prefix. This is not an arbitrary template or a second callable alias.
export function componentCapabilities(pkg: Readonly<{capabilities: readonly string[]; release?: unknown; execution?: unknown}>, id: string): readonly string[] {
  return pkg.capabilities.map(name => pkg.release && !pkg.execution ? id + '.' + name
    : name.startsWith('{id}.') ? id + name.slice(4) : name)
}
