import { currentSiteOrigin } from '@/lib/site-url-request'
import { getGatewayByName } from '@/features/payments/provider'
import { createFoundingMemberService } from './founding-member-service'
import { subscriptionRepository } from './subscription-repository'
import { NothingToCancelError, subscriptionService } from './subscription-service'

/** The Founding Member service wired to Cashfree and the Creator Pro subscriptions. Server only. */
export const foundingMemberService = createFoundingMemberService({
  getGateway: () => getGatewayByName('cashfree'),
  hasPendingPlanSignUp: async (profileId) => Boolean((await subscriptionRepository.getSubjectBilling({ kind: 'profile', profileId })).pendingCheckout),
  stopAutoPay: async (profileId) => {
    try {
      await subscriptionService.cancelAutoRenew({ subject: { kind: 'profile', profileId }, actorProfileId: profileId, actorType: 'member', endNow: true })
    } catch (error) {
      // Nothing on auto-pay (a trial or admin-given plan, or none at all): the grant ends anything else itself.
      if (!(error instanceof NothingToCancelError)) throw error
    }
  },
  closeOpenMandates: (profileId) => subscriptionService.closeMandatesForLifetimePlan({ kind: 'profile', profileId }),
  returnSiteUrl: currentSiteOrigin,
})
