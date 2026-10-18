// What the installed app declares follows into a machine three ways, as dpkg
// merges a configuration file it ships and kubectl applies a manifest: a part
// the person left as the app last applied it takes what the app declares now,
// and a part the person changed (a removal, a grant, another package) stays
// theirs. Each owner keeps what the app last applied beside its selection and
// writes both together.

/** A set, element by element: a newly declared element joins, one the app no
 * longer declares leaves, and the person's own additions and removals stay. */
export function followSet(applied: readonly string[], selected: readonly string[], declared: readonly string[]): readonly string[] {
  return [...selected.filter(id => declared.includes(id) || !applied.includes(id)),
    ...declared.filter(id => !applied.includes(id) && !selected.includes(id))]
}

/** Who installed a part. A system part is declared by the machine's own
 * configuration and follows the app with the app's grants; a user part was
 * installed by the person and follows its package only within the grants the
 * person gave it, as browsers hold an extension whose update asks for more. */
export type InstallationType = 'system' | 'user'
