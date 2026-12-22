import { Tabs } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { View, StyleSheet, ColorValue } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Colors, Type, Layout } from '@/constants/theme'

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
  // Gesture-nav phones report insets.bottom = 0; keep a minimum so labels
  // never sit on the screen edge.
  const bottom = Math.max(insets.bottom, 6)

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
        tabBarLabelStyle: {
          ...Type.caption2,
          fontWeight: '500',
          marginTop: 2,
        },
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
  tabIcon: {
    alignItems: 'center',
    justifyContent: 'center',
  },
})
