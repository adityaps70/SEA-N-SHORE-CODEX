import type { DatabaseQueryClient } from '@/lib/db/client'
import type { GatewayOrderEvent, OrderHandlerResult, ViewerConfirmResult } from '@/features/payments/order-handler-types'
import { foundingViewerResult } from './founding-member-messages'
import { foundingMemberService } from './founding-member-runtime'

/**
 * Founding Member lifetime orders ("pln_" Cashfree orders); payments/order-handlers.ts routes them here. The work lives
 * in founding-member-service.ts.
 */
export async function applyFoundingMemberGatewayEvent(tx: DatabaseQueryClient, event: GatewayOrderEvent): Promise<OrderHandlerResult> {
  return foundingMemberService.applyGatewayEvent(tx, event)
}

/** The signed-in buyer returned from Cashfree (/payments/return?order=pln_…). */
export async function confirmFoundingMemberForViewer(input: { profileId: string; providerOrderId: string }): Promise<ViewerConfirmResult> {
  return foundingViewerResult(await foundingMemberService.confirmByProviderOrderId(input))
}
