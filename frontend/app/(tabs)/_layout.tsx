import { Tabs } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { View, Text, StyleSheet, ColorValue } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Colors, Type, Layout, FontScaleCap } from '@/constants/theme'

type IoniconName = keyof typeof Ionicons.glyphMap

/** iOS tab bar idiom: outline glyph at rest, filled glyph when selected. */
function TabIcon({ name, color, focused }: { name: string; color: ColorValue; focused?: boolean }) {
  const glyph = (focused ? name : `${name}-outline`) as IoniconName
  return (
    <View style={styles.tabIcon}>
      <Ionicons name={glyph} size={24} color={color} />
    </View>
  )
}

export default function TabLayout() {
  const insets = useSafeAreaInsets()
  // Labels keep 4dp clear of the system nav bar, and a minimum of 8dp from the
  // screen edge on phones that report no inset.
  const bottom = Math.max(insets.bottom + 4, 8)

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          // No native blur in this build — a near-opaque bar material over
          // black reads like the iOS dark tab bar.
          backgroundColor: Colors.material,
          borderTopColor: Colors.separator,
          borderTopWidth: Layout.hairline,
          elevation: 0,
          paddingTop: 6,
          paddingBottom: bottom,
          height: Layout.tabBarHeight + 4 + bottom,
        },
        tabBarActiveTintColor: Colors.gold,
        tabBarInactiveTintColor: Colors.labelSecondary,
        // The bar has a fixed height, so its labels stop growing at the display cap.
        tabBarLabel: ({ color, children }) => (
          <Text style={[styles.tabLabel, { color }]} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.display}>{children}</Text>
        ),
        tabBarItemStyle: { minHeight: 48 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Wallet',
          tabBarIcon: ({ color, focused }) => <TabIcon name="wallet" color={color} focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="pos"
        options={{
          title: 'Agents',
          tabBarIcon: ({ color, focused }) => <TabIcon name="flash" color={color} focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="browse"
        options={{
          title: 'Browse',
          tabBarIcon: ({ color, focused }) => <TabIcon name="compass" color={color} focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color, focused }) => <TabIcon name="settings" color={color} focused={focused} />,
        }}
      />
    </Tabs>
  )
}

const styles = StyleSheet.create({
  tabLabel: { ...Type.caption2, fontWeight: '500', marginTop: 2 },
  tabIcon: {
    alignItems: 'center',
    justifyContent: 'center',
  },
})
