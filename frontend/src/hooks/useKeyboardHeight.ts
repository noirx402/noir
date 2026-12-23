import { useEffect, useState } from 'react'
import { Keyboard, Platform } from 'react-native'

/**
 * Height of the open keyboard in dp, 0 when closed. Unlike KeyboardAvoidingView
 * it also knows about a keyboard that was already up when the screen mounted.
 */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(() => (Keyboard.isVisible() ? Keyboard.metrics()?.height ?? 0 : 0))
  useEffect(() => {
    const ios = Platform.OS === 'ios'
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (e) => setHeight(e.endCoordinates.height))
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setHeight(0))
    return () => { show.remove(); hide.remove() }
  }, [])
  return height
}
