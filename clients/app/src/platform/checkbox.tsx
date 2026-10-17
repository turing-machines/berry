import type {CheckboxProps} from '../ui/contracts.ts'
import {useStyle} from '../ui/style.tsx'


/** Native HTML supplies Space-key activation, checked semantics and form focus. */
export function Checkbox({label, accessibilityLabel, checked, disabled, change}: CheckboxProps) {
  const {color, scaled, font} = useStyle()
  return <label style={{display: 'flex', alignItems: 'center', gap: scaled(8), minHeight: scaled(44), padding: '0 12px',
    color: disabled ? color.secondary : color.ink, cursor: disabled ? 'default' : 'pointer',
    fontFamily: font.sans, fontSize: scaled(14)}}>
    <input type="checkbox" aria-label={accessibilityLabel} checked={checked} disabled={disabled} onChange={change}
      style={{accentColor: color.accent, width: scaled(18), height: scaled(18), margin: 0}} />
    {label}
  </label>
}
