import { useCallback } from 'react'
import { BackHandler } from 'react-native'
import { useFocusEffect } from 'expo-router'

/**
 * While `active`, the phone's Back button runs `onBack` instead of leaving the
 * screen: for a step inside a screen, such as the QR shown after an amount.
 */
export function useBackTo(active: boolean, onBack: () => void): void {
  useFocusEffect(useCallback(() => {
    if (!active) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true })
    return () => sub.remove()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]))
}
