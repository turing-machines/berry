import {Linking} from 'react-native'

export async function openExternalLink(url: string): Promise<void> {
  await Linking.openURL(url)
}

export const openAccountAuthorization = openExternalLink
