// @vitest-environment jsdom
// The real popup host, sheet, dialog and button; React Native parts are plain DOM elements.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', async () => {
  const { createElement: h } = await import('react')
  const Box = ({ children }: any) => h('div', null, typeof children === 'function' ? null : children)
  const Pressable = ({ children, onPress, disabled, accessibilityLabel }: any) =>
    h('button', { onClick: onPress, disabled, 'aria-label': accessibilityLabel }, typeof children === 'function' ? null : children)
  class Value { constructor(public v: number) {} setValue(v: number) { this.v = v } interpolate() { return this } }
  const timing = (_v: any, c: any) => {
    let t: any
    return { start: (cb?: any) => { t = setTimeout(() => cb?.({ finished: true }), c.duration) }, stop: () => clearTimeout(t) }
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
const press = (label: string) => act(async () => button(label)!.click())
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

describe.each(['sign', 'confirm'] as const)('popup.%s with another request waiting', (kind) => {
  it.each([['Own', true], ['Close', false]])('an answer on %s belongs to the request on screen', async (label, value) => {
    let own!: ReturnType<typeof ask>, next!: ReturnType<typeof ask>
    await act(async () => { own = ask(kind, 'Own'); next = ask('sign', 'Approve') })
    await wait(300)
    await press(label)
    await wait(100)
    await press(label)
    await wait(1000)
    expect(own.mock.calls).toEqual([[value]])
    expect(next).not.toHaveBeenCalled()
    // The next one is on screen and takes its own answer.
    await press('Approve')
    await wait(300)
    expect(next.mock.calls).toEqual([[true]])
    expect(button('Approve')).toBeNull()
  })
})

it('keeps the first of two different answers, and later requests still work', async () => {
  let own!: ReturnType<typeof ask>, later!: ReturnType<typeof ask>
  await act(async () => { own = ask('sign', 'Own') })
  await wait(300)
  await press('Own')
  await wait(50)
  await press('Close')
  await act(async () => { later = ask('sign', 'Approve') })
  await wait(1000)
  expect(own.mock.calls).toEqual([[true]])
  expect(later).not.toHaveBeenCalled()
  await press('Close')
  await wait(300)
  expect(later.mock.calls).toEqual([[false]])
})

it('draws each request with its own elements', async () => {
  await act(async () => { ask('sign', 'Pay'); ask('sign', 'Pay') })
  await wait(300)
  const first = button('Pay')!
  await press('Pay')
  await wait(600)
  expect(button('Pay')).not.toBeNull()
  expect(button('Pay')).not.toBe(first)
})

it('opens and closes at the same pace', async () => {
  let own!: ReturnType<typeof ask>, next!: ReturnType<typeof ask>
  await act(async () => { own = ask('sign', 'Own'); next = ask('sign', 'Approve') })
  expect(button('Own')).not.toBeNull()
  await press('Own')
  await wait(199)
  expect(own).not.toHaveBeenCalled()
  await wait(2)
  expect(own).toHaveBeenCalledWith(true)
  expect(button('Approve')).not.toBeNull()
  await press('Approve')
  await wait(201)
  expect(next).toHaveBeenCalledWith(true)
})
