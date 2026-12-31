// @vitest-environment jsdom
// Popups on a slow phone: closing takes longer than the host waits before it opens the next request.
// The real popup host, sheet, dialog and button; React Native parts are plain DOM elements.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('react-native', async () => {
  const { createElement: h } = await import('react')
  const Box = ({ children }: any) => h('div', null, typeof children === 'function' ? null : children)
  const Pressable = ({ children, onPress, disabled, accessibilityLabel }: any) =>
    h('button', { onClick: onPress, disabled, 'aria-label': accessibilityLabel }, typeof children === 'function' ? null : children)
  class Value { constructor(public v: number) {} setValue(v: number) { this.v = v } interpolate() { return this } }
  const timing = (_v: any, c: any) => {
    let t: any
    return { start: (cb?: any) => { t = setTimeout(() => cb?.({ finished: true }), 5 * c.duration) }, stop: () => clearTimeout(t) }
  }
  return {
    View: Box, Text: Box, Modal: Box, ScrollView: Box, KeyboardAvoidingView: Box, ActivityIndicator: Box, Pressable,
    Animated: { View: Box, Value, timing, add: (a: any) => a },
    Easing: { out: (x: any) => x, in: (x: any) => x, cubic: 0, quad: 0 },
    StyleSheet: { create: (x: any) => x, flatten: (x: any) => Object.assign({}, ...[x].flat(9).filter(Boolean)), absoluteFill: {}, hairlineWidth: 1 },
    Platform: { OS: 'android', select: (o: any) => o.android ?? o.default },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    useWindowDimensions: () => ({ height: 800, width: 360 }),
  }
})
vi.mock('react-native-reanimated', () => {
  const id = (x: any) => x
  return { default: { createAnimatedComponent: id }, useReducedMotion: () => false, useSharedValue: (v: any) => ({ value: v }), useAnimatedStyle: () => ({}), withTiming: id, withSpring: id }
})
vi.mock('expo-haptics', () => ({ impactAsync: async () => {}, notificationAsync: async () => {}, ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }))
vi.mock('@/components/ui/List', () => ({ GroupedRow: () => null, GroupedSection: () => null }))
vi.mock('@/components/brand/VerifyingPulse', () => ({ VerifyingPulse: () => null }))

import { act, createElement } from 'react'
// @ts-expect-error The app has no @types/react-dom.
import { createRoot } from 'react-dom/client'
import { PopupHost, popup } from '@/components/popup/Popup'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let el: HTMLElement
let root: { render: (el: unknown) => void; unmount: () => void }
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const button = (label: string) => el.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement | null
const ask = (kind: 'sign' | 'confirm', confirmLabel: string) => {
  const answer = vi.fn()
  void popup[kind]({ title: `${confirmLabel}?`, confirmLabel }).then(answer)
  return answer
}

beforeEach(async () => {
  vi.useFakeTimers()
  el = document.createElement('div')
  root = createRoot(el)
  await act(async () => root.render(createElement(PopupHost)))
})
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers() })

it.each(['sign', 'confirm'] as const)('popup.%s: the next request gets its own elements and its own answer', async (kind) => {
  let first!: ReturnType<typeof ask>, next!: ReturnType<typeof ask>
  await act(async () => { first = ask(kind, 'Pay'); next = ask(kind, 'Pay') })
  await wait(2000)
  const shown = button('Pay')!
  await act(async () => shown.click())
  // The first request is answered and the next one is up, before the closing animation would have ended.
  await wait(205)
  expect(first.mock.calls).toEqual([[true]])
  await act(async () => shown.click())
  await wait(2000)
  expect(next).not.toHaveBeenCalled()
  expect(button('Pay')).not.toBeNull()
  expect(button('Pay')).not.toBe(shown)
  await act(async () => button('Pay')!.click())
  await wait(205)
  expect(next.mock.calls).toEqual([[true]])
})
