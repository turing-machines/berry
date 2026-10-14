import {Ionicons} from '@expo/vector-icons'
import type {SelectProps} from '../ui/contracts.ts'
import {useCompactControls, useControlDescription} from '../ui/control-density.tsx'
import {useTheme} from '../ui/theme.tsx'

// The native select owns its popup, keyboard navigation and focus. Updating an
// acknowledged value never replaces the control or the surrounding dialog.
export function Select({label, value, options, disabled = false, change}: SelectProps) {
  const {color} = useTheme(), compact = useCompactControls(), description = useControlDescription()
  const selected = options.find(option => option.value === value)
  const groups: {name?: string; options: typeof options[number][]}[] = []
  for (const option of options) {
    const group = groups.at(-1)
    if (group && group.name === option.group) group.options.push(option)
    else groups.push({...option.group ? {name: option.group} : {}, options: [option]})
  }
  const choice = (option: typeof options[number]) => <option key={option.value} value={option.value} title={option.description}>{option.name}</option>
  return <div style={{display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, width: '100%',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'}}>
    <div style={{position: 'relative', minWidth: 0}}>
    <select aria-label={label} aria-description={description} value={value} aria-disabled={disabled}
      onPointerDown={event => {if (disabled) event.preventDefault()}}
      onKeyDown={event => {if (disabled && event.key !== 'Tab') event.preventDefault()}}
      onChange={event => {if (!disabled) change(event.currentTarget.value)}}
      style={{appearance: 'none', boxSizing: 'border-box', width: '100%', minWidth: 0, minHeight: compact ? 38 : 48,
        padding: '8px 32px 8px 11px', border: `1px solid ${color.border}`, borderRadius: compact ? 8 : 12,
        background: color.panel, color: color.ink, font: 'inherit', fontSize: compact ? 13 : 15,
        textOverflow: 'ellipsis', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1}}>
      {!options.some(option => option.value === value) && <option value={value} disabled>{value}</option>}
      {groups.map((group, index) => group.name ? <optgroup key={index} label={group.name}>{group.options.map(choice)}</optgroup> : group.options.map(choice))}
    </select>
    <span aria-hidden style={{position: 'absolute', right: 10, top: 0, bottom: 0, display: 'flex', alignItems: 'center', pointerEvents: 'none'}}>
      <Ionicons name="chevron-down" size={14} color={color.muted} />
    </span>
    </div>
    {!!selected?.description && <span style={{color: color.secondary, fontSize: 12, lineHeight: '18px'}}>{selected.description}</span>}
  </div>
}
