import { Text } from 'react-native'
export function SiteView({name}: {url: string; name: string}) {
  return <Text>{name} is available in the desktop and web clients.</Text>
}
