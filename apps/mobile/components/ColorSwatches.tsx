import { Pressable, StyleSheet, View } from 'react-native'

type Props = {
  colors: readonly string[]
  value: string
  onChange: (color: string) => void
}

/** Colour picker row, like the web modals: a ring marks the chosen swatch. */
export function ColorSwatches({ colors: swatches, value, onChange }: Props) {
  // A colour saved elsewhere (Notion, older palette) stays visible and selected.
  const all = value && !swatches.includes(value) ? [value, ...swatches] : [...swatches]
  return (
    <View style={styles.row} accessibilityRole="radiogroup">
      {all.map((color) => {
        const active = color === value
        return (
          <Pressable
            key={color}
            onPress={() => onChange(color)}
            style={styles.hit}
            accessibilityRole="radio"
            accessibilityState={{ checked: active }}
            accessibilityLabel={`צבע ${color}`}
          >
            <View style={[styles.swatch, { backgroundColor: color }, active && styles.swatchActive]} />
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 4 },
  hit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 3, borderColor: 'transparent' },
  swatchActive: { borderColor: '#ffffff' },
})
