import type {ReactNode} from 'react'
import type {Ionicons} from '@expo/vector-icons'
import type {TextInputProps, TextProps} from 'react-native'

// Presentation values and callbacks only. Platform implementations provide
// interaction/focus behavior; feature owners decide what an action does.
export type IconName = keyof typeof Ionicons.glyphMap
export type ButtonProps = {
  label: string
  accessibilityLabel?: string
  onPress(): void
  disabled?: boolean
  icon?: IconName
  primary?: boolean
  compact?: boolean
  selected?: boolean
}
export type MenuAction = {label: string; icon: IconName; onPress(): void; disabled?: boolean; selected?: boolean}
// A menu shows what it belongs to when it has a name for it, an ellipsis otherwise.
export type ActionMenuProps = {label: string; title: string; groups: readonly (readonly MenuAction[])[]; trigger?: ReactNode}
export type CheckboxProps = {label: string; accessibilityLabel: string; checked: boolean; disabled: boolean; change(): void}
export type DialogProps = {title: string; close(): void; children: ReactNode; wide?: boolean; maxWidth?: number; edge?: 'left' | 'right' | 'top' | 'bottom'}
// A splitter sizes one pane, which lies before or after it, and names that pane.
export type SplitterProps = {value: number; min: number; max: number; onChange(value: number): void; onDrag(active: boolean): void
  label: string; controls: string; pane: 'before' | 'after'}
// A window's own menu is its title, opening what the window shows.
export type WindowBarProps = {title: string; status?: string | undefined; problem?: boolean; actions?: ReactNode
  menu?: Omit<ActionMenuProps, 'trigger'> | undefined}
export type ThemeStylesProps = {dark: boolean; thumb: string; hover: string; track: string; focus: string}
export type TextFieldProps = Omit<TextInputProps, 'accessibilityLabel'> & {
  accessibilityLabel: string
  label?: string
  description?: string | undefined
  error?: string | undefined
  trailing?: ReactNode
}
export type NoticeProps = Omit<TextProps, 'accessibilityRole' | 'accessibilityLiveRegion'> & {
  tone?: 'error' | 'status' | 'info'
}

export type ChoicesProps = {
  label: string; options: readonly {id:string;label:string;description?:string}[]; selected: readonly string[]
  multiple?: boolean; disabled: boolean; change(id:string):void
}

export type SelectProps = {
  label: string; value: string; disabled?: boolean; change(value: string): void
  options: readonly {value: string; name: string; group?: string; description?: string}[]
}
