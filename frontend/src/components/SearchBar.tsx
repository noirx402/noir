import { View, TextInput, StyleSheet } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, Type, Layout } from '@/constants/theme'

interface SearchBarProps {
  value: string
  onChangeText: (text: string) => void
  placeholder?: string
  onClear?: () => void
}

export function SearchBar({
  value,
  onChangeText,
  placeholder = 'Search...',
  onClear,
}: SearchBarProps) {
  return (
    <View style={styles.container}>
      <Ionicons name="search-outline" size={18} color={Colors.mutedWhite} />
      <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={Colors.mutedWhite}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={placeholder}
        accessibilityRole="search"
      />
      {value.length > 0 && (
        <PressableScale onPress={() => { onChangeText(''); onClear?.() }} hitSlop={13}
          accessibilityLabel="Clear search"
          accessibilityHint="Clears the current search text"
          accessibilityRole="button"
        >
          <Ionicons name="close-circle" size={18} color={Colors.mutedWhite} />
        </PressableScale>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.midGrey,
    borderRadius: Layout.groupRadius,
    paddingHorizontal: Spacing.md,
    minHeight: 44,
    gap: Spacing.sm,
  },
  input: {
    flex: 1,
    fontSize: Type.body.fontSize,
    color: Colors.white,
    minHeight: 44,
    padding: 0,
  },
})
