import { useRouter } from 'expo-router'
import { ImportWalletScreen } from '@/screens/ImportWalletScreen'
import { useAppStore } from '@/store/useAppStore'
import { WalletKeys } from '@/services/wallet'
import { fundNewAccount } from '@/lib/testnetFunding'
import { useToast } from '@/components/ToastProvider'

export default function ImportWalletRoute() {
  const router = useRouter()
  const { setUser, setIsOnboarded, isOnboarded } = useAppStore()

  const toast = useToast()

  const handleComplete = async (keys: WalletKeys, moreAccounts: number) => {
    // In the background: an imported wallet is usually funded already, and
    // nobody should wait on the button for the network.
    void fundNewAccount(keys.stellarPublic)

    // Already onboarded — just adding another wallet. Go back.
    if (isOnboarded) {
      if (moreAccounts > 0) {
        toast.success('Wallet imported', `${moreAccounts} more ${moreAccounts === 1 ? 'account' : 'accounts'} from this phrase added to Accounts.`)
      }
      router.back()
      return
    }

    setUser({
      id: Math.random().toString(36).slice(2),
      email: '',
      phoneNumber: '',
      stellarPublicKey: keys.stellarPublic,
      role: 'consumer',
      displayName: 'My Wallet',
    })
    setIsOnboarded(true)

    // Name + backup password before the wallet is reachable on this device.
    router.replace('/setup-profile')
  }

  return <ImportWalletScreen onComplete={handleComplete} onBack={() => router.back()} />
}
