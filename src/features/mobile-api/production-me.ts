import { getProfilePortfolio } from '@/features/profiles/profile-portfolio-repository'
import { createMobileMe } from './me'

/** GET /api/mobile/v1/me (part B5): the member's own portfolio, read by id for the bearer member, for `completion`. */
export const mobileMe = createMobileMe({ portfolio: getProfilePortfolio })
