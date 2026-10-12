import {useState} from 'react'
import {Text, View} from 'react-native'
import {Checkbox} from '../platform/checkbox'
import {Button} from '../ui/button.tsx'
import {CollectionSearch} from '../ui/collection.tsx'
import {useTheme} from '../ui/theme.tsx'

type Permission = {id: string; title: string; description?: string; available?: boolean; reason?: string}

/** Filtering changes presentation only. The caller owns selection and admission. */
export function PermissionList({items, selected, disabled = false, disabledFor, labelFor, change}: {
  items: readonly Permission[]; selected: readonly string[]; disabled?: boolean;
  disabledFor?(item: Permission): boolean; labelFor?(item: Permission): string; change(id: string): void
}) {
  const {color} = useTheme(), [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase()
  const visible = items.filter(item => [item.id, item.title, item.description, item.reason].some(text => text?.toLocaleLowerCase().includes(query)))
  return <View style={{gap: 10, minWidth: 0}}>
    {(items.length > 6 || !!search) && <CollectionSearch label="Search permissions" value={search} onChange={setSearch} />}
    <Text accessibilityLiveRegion="polite" style={{color: color.secondary, fontSize: 12}}>
      {items.filter(item => selected.includes(item.id)).length} of {items.length} allowed{query ? ` · ${visible.length} matching` : ''}
    </Text>
    <View style={{borderWidth: 1, borderColor: color.border, borderRadius: 14, backgroundColor: color.surface}}>
      {visible.map((item, index) => <PermissionRow key={item.id} item={item} first={index === 0} checked={selected.includes(item.id)}
        disabled={disabled || disabledFor?.(item) === true} label={labelFor?.(item) ?? item.title} change={() => change(item.id)} />)}
      {!visible.length && <Text style={{color: color.secondary, padding: 18}}>{items.length ? 'No matching permissions. Try a tool name or description.' : 'No permissions requested.'}</Text>}
    </View>
  </View>
}

function PermissionRow({item, first, checked, disabled, label, change}: {
  item: Permission; first: boolean; checked: boolean; disabled: boolean; label: string; change(): void
}) {
  const {color} = useTheme(), [expanded, setExpanded] = useState(false)
  const long = (item.description?.length ?? 0) > 220
  return <View style={{padding: 14, gap: 6, borderTopWidth: first ? 0 : 1, borderTopColor: color.border}}>
    <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: 12}}>
      <View style={{flex: 1, minWidth: 0, gap: 5}}>
        <Text style={{color: color.ink, fontSize: 14, lineHeight: 22, fontWeight: '600'}}>{item.title || item.id}</Text>
        {!!item.description && <Text selectable numberOfLines={long && !expanded ? 3 : undefined}
          style={{color: color.secondary, fontSize: 13, lineHeight: 20}}>{item.description}</Text>}
        {item.available === false && <Text style={{color: color.danger, fontSize: 13, lineHeight: 20}}>{item.reason || 'Unavailable on this machine'}</Text>}
      </View>
      <Checkbox label="" accessibilityLabel={label} checked={checked} disabled={disabled} change={change} />
    </View>
    {long && <View style={{alignItems: 'flex-start'}}><Button label={expanded ? 'Less detail' : 'Full description'}
      accessibilityLabel={`${expanded ? 'Hide' : 'Read'} description for ${item.title}`} onPress={() => setExpanded(!expanded)} /></View>}
  </View>
}
