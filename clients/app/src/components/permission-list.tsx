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

const categories = {platform: 'Platform', components: 'Components', models: 'Models', compositions: 'Compositions', internal: 'Internal', other: 'Other access'} satisfies Record<NonNullable<Permission['presentation']>['category'] | 'other', string>

/** Filtering changes presentation only. The caller owns selection and admission. */
export function PermissionList({items, selected, disabled = false, disabledFor, labelFor, change}: {
  items: readonly Permission[]; selected: readonly string[]; disabled?: boolean;
  disabledFor?(item: Permission): boolean; labelFor?(item: Permission): string; change(id: string): void
}) {
  const {color} = useTheme(), [search, setSearch] = useState(''), [width, setWidth] = useState(0)
  const [category, setCategory] = useState<keyof typeof categories | 'all'>('all')
  // Measure the containing pane: a wide desktop can still host a narrow dock.
  const columns = Math.max(1, Math.min(3, Math.floor((width + 12) / 332)))
  const choiceWidth = columns === 1 ? '100%' : Math.floor((width - (columns - 1) * 12) / columns)
  const query = search.trim().toLocaleLowerCase()
  const counts = new Map<string, number>()
  for (const item of items) {
    const key = item.presentation?.category ?? 'other'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const filtered = !!query || category !== 'all'
  const visible = items.filter(item => (category === 'all' || (item.presentation?.category ?? 'other') === category)
    && [item.id, item.title, item.description, item.reason, item.presentation?.category,
      item.presentation?.group].some(text => text?.toLocaleLowerCase().includes(query)))
  const grouped = items.some(item => item.presentation)
  const groups = new Map<string, {title: string; items: Permission[]}>()
  for (const item of visible) {
    const info = grouped ? item.presentation : undefined
    const title = info ? `${categories[info.category]}${info.group ? ` · ${info.group}` : ''}` : grouped ? categories.other : ''
    const key = info ? `${Object.keys(categories).indexOf(info.category)}:${info.group}` : '9:'
    const group = groups.get(key) ?? {title, items: []}
    group.items.push(item); groups.set(key, group)
  }
  return <CompactControls><View style={{gap: 12, minWidth: 0, paddingTop: 12}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12}}>
      {(items.length > 6 || !!search) && <View style={{flexGrow: 1, flexBasis: 220, minWidth: 0}}>
        <CollectionSearch label="Search permissions" value={search} onChange={setSearch} />
      </View>}
      <Text accessibilityLiveRegion="polite" style={{color: color.secondary, fontSize: 12}}>
        {items.filter(item => selected.includes(item.id)).length} of {items.length} allowed{filtered ? ` · ${visible.length} matching` : ''}
      </Text>
    </View>
    {(grouped || category !== 'all') && <View accessibilityLabel="Permission categories" style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
      <Button label={`All categories (${items.length})`} accessibilityLabel="All categories" selected={category === 'all'} onPress={() => setCategory('all')} />
      {(Object.keys(categories) as (keyof typeof categories)[]).filter(key => counts.has(key) || category === key).map(key =>
        <Button key={key} label={`${categories[key]} (${counts.get(key) ?? 0})`} accessibilityLabel={`Category: ${categories[key]}`}
          selected={category === key} onPress={() => setCategory(key)} />)}
    </View>}
    <View onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={{gap: 16, minWidth: 0}}>
      {[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, group]) => <View key={key} style={{gap: 8, minWidth: 0}}>
        {!!group.title && <Text accessibilityRole="header" style={{color: color.secondary, fontSize: 13, fontWeight: '600'}}>{group.title}</Text>}
        <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', gap: 12, minWidth: 0}}>
          {group.items.map(item => <PermissionRow key={item.id} item={item} width={choiceWidth} checked={selected.includes(item.id)}
            disabled={disabled || disabledFor?.(item) === true} label={labelFor?.(item) ?? item.title} change={() => change(item.id)} />)}
        </View>
      </View>)}
      {!visible.length && <View style={{gap: 8, alignItems: 'flex-start', padding: 20}}>
        <Text style={{color: color.secondary, fontSize: 13, lineHeight: 20}}>{items.length ? 'No matching permissions. Try another category or search.' : 'No permissions requested.'}</Text>
        {filtered && <Button label="Clear filters" onPress={() => {setSearch(''); setCategory('all')}} />}
      </View>}
    </View>
  </View></CompactControls>
}

function PermissionRow({item, width, checked, disabled, label, change}: {
  item: Permission; width: number | '100%'; checked: boolean; disabled: boolean; label: string; change(): void
}) {
  const {color} = useTheme(), [expanded, setExpanded] = useState(false)
  const long = (item.description?.length ?? 0) > 220
  const delegated = !!item.delegation || !!item.selected?.delegation || !!item.applied?.delegation
  return <View testID="permission-choice" style={{width, minWidth: 0, paddingVertical: 10, paddingRight: 12, paddingLeft: 4, gap: 6,
    borderWidth: 1, borderColor: color.border, borderRadius: 10, backgroundColor: checked ? color.panel : color.surface}}>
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
