import {useState} from 'react'
import {Text, View} from 'react-native'
import {Checkbox} from '../platform/checkbox'
import {Button} from '../ui/button.tsx'
import {CollectionSearch} from '../ui/collection.tsx'
import {useTheme} from '../ui/theme.tsx'
import {CompactControls} from '../ui/control-density.tsx'
import type {ConversationSettings} from '../../../../server/protocol.ts'
import {DelegationDetails, DelegationSummary, type DelegationFacts} from './delegation.tsx'

type Permission = Pick<ConversationSettings['choices'][number], 'id' | 'title'>
  & Partial<Omit<ConversationSettings['choices'][number], 'id' | 'title'>> & DelegationFacts

/** Filtering changes presentation only. The caller owns selection and admission. */
export function PermissionList({items, selected, disabled = false, disabledFor, labelFor, change}: {
  items: readonly Permission[]; selected: readonly string[]; disabled?: boolean;
  disabledFor?(item: Permission): boolean; labelFor?(item: Permission): string; change(id: string): void
}) {
  const {color} = useTheme(), [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase()
  const visible = items.filter(item => [item.id, item.title, item.description, item.reason].some(text => text?.toLocaleLowerCase().includes(query)))
  return <CompactControls><View style={{gap: 12, minWidth: 0, paddingTop: 12}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12}}>
      {(items.length > 6 || !!search) && <View style={{flexGrow: 1, flexBasis: 220, minWidth: 0}}>
        <CollectionSearch label="Search permissions" value={search} onChange={setSearch} />
      </View>}
      <Text accessibilityLiveRegion="polite" style={{color: color.secondary, fontSize: 12}}>
        {items.filter(item => selected.includes(item.id)).length} of {items.length} allowed{query ? ` · ${visible.length} matching` : ''}
      </Text>
    </View>
    <View style={{borderWidth: 1, borderColor: color.border, borderRadius: 10, overflow: 'hidden'}}>
      {visible.map((item, index) => <PermissionRow key={item.id} item={item} first={index === 0} checked={selected.includes(item.id)}
        disabled={disabled || disabledFor?.(item) === true} label={labelFor?.(item) ?? item.title} change={() => change(item.id)} />)}
      {!visible.length && <Text style={{color: color.secondary, fontSize: 13, lineHeight: 20, padding: 20}}>{items.length ? 'No matching permissions. Try a tool name or description.' : 'No permissions requested.'}</Text>}
    </View>
  </View></CompactControls>
}

function PermissionRow({item, first, checked, disabled, label, change}: {
  item: Permission; first: boolean; checked: boolean; disabled: boolean; label: string; change(): void
}) {
  const {color} = useTheme(), [expanded, setExpanded] = useState(false)
  const long = (item.description?.length ?? 0) > 220
  const delegated = !!item.delegation || !!item.selected?.delegation || !!item.applied?.delegation
  return <View style={{paddingVertical: 10, paddingRight: 12, paddingLeft: 4, gap: 6, borderTopWidth: first ? 0 : 1,
    borderTopColor: color.border, backgroundColor: checked ? color.panel : color.surface}}>
    <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: 4}}>
      <Checkbox label="" accessibilityLabel={label} checked={checked} disabled={disabled} change={change} />
      <View style={{flex: 1, minWidth: 0, gap: 4, paddingVertical: 4}}>
        <Text style={{color: color.ink, fontSize: 13, lineHeight: 20, fontWeight: '600'}}>{item.title || item.id}</Text>
        {!!item.description && <Text selectable numberOfLines={long && !expanded ? 2 : undefined}
          style={{color: color.secondary, fontSize: 12, lineHeight: 18}}>{item.description}</Text>}
        {item.available === false && <Text style={{color: color.danger, fontSize: 12, lineHeight: 18}}>{item.reason || 'Unavailable on this machine'}</Text>}
        {expanded && <><DelegationSummary item={item} color={color} /><DelegationDetails item={item} color={color} /></>}
      </View>
      {(long || delegated) && <Button compact icon={expanded ? 'chevron-up' : 'chevron-down'}
        label={expanded ? 'Less detail' : delegated ? 'Access details' : 'Full description'}
        accessibilityLabel={`${expanded ? 'Hide' : 'Read'} ${delegated ? 'access details' : 'description'} for ${item.title}`} onPress={() => setExpanded(!expanded)} />}
    </View>
  </View>
}
