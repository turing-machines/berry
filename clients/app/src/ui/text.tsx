import {createContext, useContext, type ComponentPropsWithRef} from 'react'
import {Text as PlatformText, TextInput as PlatformTextInput} from 'react-native'
import {useStyle} from './style.tsx'

// Every line of the client's text is set in the style's typeface. The platform
// primitives name the system font themselves, so the outermost text gives the
// style's family; nested text inherits its parent's, such as code's.
const Nested = createContext(false)
export function Text({style, children, ...props}: ComponentPropsWithRef<typeof PlatformText>) {
  const {font} = useStyle(), nested = useContext(Nested)
  return <PlatformText {...props} style={font.sans && !nested ? [{fontFamily: font.sans}, style] : style}>
    <Nested.Provider value>{children}</Nested.Provider>
  </PlatformText>
}

// Refs keep the platform input's own instance type.
export type TextInput = PlatformTextInput
export function TextInput({style, ...props}: ComponentPropsWithRef<typeof PlatformTextInput>) {
  const {font} = useStyle()
  return <PlatformTextInput {...props} style={font.sans ? [{fontFamily: font.sans}, style] : style} />
}
