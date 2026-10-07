import {useTheme} from '../theme.tsx'

export type CheckboxProps = {label: string; accessibilityLabel: string; checked: boolean; disabled: boolean; change(): void}

/** Native HTML supplies Space-key activation, checked semantics and form focus. */
export function Checkbox({label, accessibilityLabel, checked, disabled, change}: CheckboxProps) {
  const {color} = useTheme()
  return <label style={{display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '0 12px',
    color: disabled ? color.secondary : color.ink, cursor: disabled ? 'default' : 'pointer',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif', fontSize: 14}}>
    <input type="checkbox" aria-label={accessibilityLabel} checked={checked} disabled={disabled} onChange={change}
      style={{accentColor: color.accent, width: 18, height: 18, margin: 0}} />
    {label}
  </label>
}
