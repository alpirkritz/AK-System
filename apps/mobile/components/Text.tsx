import type { Ref } from 'react'
import {
  StyleSheet,
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputProps,
  type TextProps,
} from 'react-native'
import { fonts } from '../lib/theme'

/**
 * App-wide text primitives. Same API as React Native's, with the web app's
 * typeface (Heebo) applied underneath any style the caller passes.
 */
export function Text({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={[styles.font, style]} />
}

export function TextInput({
  style,
  ref,
  ...rest
}: TextInputProps & { ref?: Ref<RNTextInput> }) {
  return <RNTextInput ref={ref} {...rest} style={[styles.font, style]} />
}
// Lets `useRef<TextInput>` keep working after the import swap.
export type TextInput = RNTextInput

const styles = StyleSheet.create({
  font: { fontFamily: fonts.family },
})
