import createIconSet from '@expo/vector-icons/createIconSet'
import {glyphs} from './glyphs.ts'
import font from './lucide.json'
import file from '../../assets/icons/lucide.ttf'

export type IconName = keyof typeof glyphs

// One icon set for the whole app, the line family the generated UI catalog also
// draws. A glyph is decoration: the control that holds it carries its name.
const Glyph = createIconSet(Object.fromEntries(Object.entries(glyphs).map(([name, glyph]) => [name, font.glyphs[glyph]])) as Record<IconName, number>,
  'lucide', file)

export function Icon({name, size = 16, color}: {name: IconName; size?: number; color: string}) {
  return <Glyph name={name} size={size} color={color} accessible={false} aria-hidden />
}
