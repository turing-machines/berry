import { Text } from 'react-native'
import type { Json } from '../../../../machine/memory/value.ts'
export function SiteView({name}: {url: string; name: string; format?: string | undefined; inline?: boolean; initial?: Json | undefined; onResize?: ((height: number) => void) | undefined; bridge?: ((command: unknown) => Promise<Json>) | undefined}) {
  return <Text>{name} is available in the desktop and web clients.</Text>
}
