import type {ResolvedStyle} from './styles.ts'
import type {ReactNode, Ref} from 'react'
import type {TextInputProps, TextProps, View} from 'react-native'
import type {IconName} from './glyphs.ts'

// Presentation values and callbacks only. Platform implementations provide
// interaction/focus behavior; feature owners decide what an action does.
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
export type MenuAction = Readonly<{label: string; icon: IconName; onPress(): void; disabled?: boolean; selected?: boolean}>
// An owner's own control, such as a taskbar entry, opens the menu and anchors it.
export type MenuTrigger = Readonly<{anchor: Ref<View>; expanded: boolean; open(): void}>
// A menu opens from what it belongs to: a name in the menu's own button, or
// the owner's control. Its header says whose options these are.
export type ActionMenuProps = Readonly<{label: string; title: string; groups: readonly (readonly MenuAction[])[]; header?: ReactNode
  trigger: ReactNode | ((menu: MenuTrigger) => ReactNode)}>
export type CheckboxProps = {label: string; accessibilityLabel: string; checked: boolean; disabled: boolean; change(): void}
export type DialogProps = {title: string; close(): void; children: ReactNode; wide?: boolean; maxWidth?: number}
// A splitter sizes one pane, which lies before or after it, and names that pane.
export type SplitterProps = {value: number; min: number; max: number; onChange(value: number): void; onDrag(active: boolean): void
  label: string; controls: string; pane: 'before' | 'after'}
// A window's own menu is its title, opening what the window shows.
export type WindowBarProps = {title: string; status?: string | undefined; problem?: boolean | undefined; actions?: ReactNode
  menu?: Omit<ActionMenuProps, 'trigger'> | undefined}
// A pane beside the main work has a bar of its own, as the window has: it names
// what the pane shows with its icon, and goes back or closes. Its place in the
// window keeps its controls clear of the system's window buttons.
export type BarControl = Readonly<{label: string; onPress(): void}>
export type PaneBarProps = WindowBarProps & {icon?: ReactNode; back?: BarControl | undefined; close?: BarControl | undefined
  place: Readonly<{left: number; width: number}> | undefined}
export type ThemeStylesProps = {style: ResolvedStyle}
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
