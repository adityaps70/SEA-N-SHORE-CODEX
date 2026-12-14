import { networkMemberActions } from '@/features/network/member-actions'
import { getNetworkHubFor } from '@/features/network/queries'
import { createMobileNetwork } from './network'

export const mobileNetwork = createMobileNetwork({ getNetworkHubFor, actions: networkMemberActions })
