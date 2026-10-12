import {ScrollView, Text, View} from 'react-native'
// Read-only presentation facts, structurally supplied by the permission owner.
// The presenter neither chooses a preparation nor interprets its authority.
type Delegation = Readonly<{permissions: readonly string[]; defaults: readonly string[]}>
export type DelegationFacts = Readonly<{delegation?: Delegation;
  selected?: Readonly<{version: string; delegation?: Delegation}>;
  applied?: Readonly<{version: string; delegation?: Delegation}>}>
type Permission = DelegationFacts
type Color = Readonly<{ink: string; secondary: string}>
const scope = (delegation: Permission['delegation']) => delegation === undefined ? ''
  : JSON.stringify([[...delegation.permissions].sort(), [...delegation.defaults].sort()])

export function DelegationSummary({item, color}: {item: Permission; color: Color}) {
  return <>
    {item.delegation && <Text style={{color: color.ink, fontSize: 12}}>
      Can delegate {item.delegation.permissions.length} capabilities independently of the caller
    </Text>}
    {item.selected && scope(item.selected.delegation) !== scope(item.delegation)
      && <Text style={{color: color.secondary, fontSize: 12}}>The prepared delegation differs from this current choice.</Text>}
  </>
}

// Both the static client and the installed catalog render the same captured
// facts. Expanding details never discovers, selects or grants a capability.
export function DelegationDetails({item, color}: {item: Permission; color: Color}) {
  if (!item.delegation && !item.selected?.delegation && !item.applied?.delegation) return null
  return <ScrollView style={{maxHeight: 200}} nestedScrollEnabled>
    {[
      {name: 'Current preparation choice', binding: item},
      ...(item.selected ? [{name: 'Saved preparation', binding: item.selected}] : []),
      ...(item.applied && (item.applied.version !== item.selected?.version || scope(item.applied.delegation) !== scope(item.selected?.delegation))
        ? [{name: 'Applied to conversation', binding: item.applied}] : []),
    ].map(({name, binding}) => <View key={name} style={{gap: 4, marginTop: 8}}>
      <Text style={{color: color.ink, fontSize: 12, fontWeight: '600'}}>{name}</Text>
      <Text selectable style={{color: color.secondary, fontSize: 12, lineHeight: 18}}>{binding.delegation
        ? binding.delegation.permissions.join('\n') || 'No delegated resource grants.' : 'Uses caller authority.'}</Text>
      {!!binding.delegation?.defaults.length && <Text selectable style={{color: color.secondary, fontSize: 12, lineHeight: 18}}>
        Preparation defaults: {binding.delegation.defaults.join(', ')}
      </Text>}
    </View>)}
  </ScrollView>
}
