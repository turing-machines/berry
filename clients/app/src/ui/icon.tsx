import createIconSet from '@expo/vector-icons/createIconSet'
import {glyphs, type IconName} from './glyphs.ts'
import font from './lucide.json'
import file from '../../assets/icons/lucide.ttf'
import {useStyle} from './style.tsx'


// One icon set for the whole app, the line family the generated UI catalog also
// draws. A glyph is decoration: the control that holds it carries its name.
const Glyph = createIconSet(Object.fromEntries(Object.entries(glyphs).map(([name, glyph]) => [name, font.glyphs[glyph]])) as Record<IconName, number>,
  'lucide', file)

// The size is the Berry design's; the style scales it with the rest.
export function Icon({name, size = 16, color}: {name: IconName; size?: number; color: string}) {
  const {scaled} = useStyle()
  return <Glyph name={name} size={scaled(size)} color={color} accessible={false} aria-hidden />
}
