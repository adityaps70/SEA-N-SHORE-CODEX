'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { planCouponRepository, PlanCouponExistsError } from './plan-coupon-repository'
import { planCouponInputSchema } from './plan-coupons'

export type PlanCouponActionResult =
  | { ok: true; message: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> }

const COUPON_PATH = '/admin/billing/coupons'

async function requireAdmin() {
  try {
    return await requirePlatformAdministratorUser()
  } catch {
    return null
  }
}

/** Admin › Billing › Coupons: a new code (owner, 30 Nov). Prices of paying members never change. */
export async function createPlanCouponAction(input: unknown): Promise<PlanCouponActionResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can create coupons.' }
  const parsed = planCouponInputSchema.safeParse(input)
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {}
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? 'form')
      fieldErrors[field] ??= issue.message
    }
    return { ok: false, error: 'Check the highlighted fields.', fieldErrors }
  }
  try {
    const coupon = await planCouponRepository.create(parsed.data, admin.id)
    revalidatePath(COUPON_PATH)
    return { ok: true, message: `${coupon.code} is ready to use.` }
  } catch (error) {
    if (error instanceof PlanCouponExistsError) return { ok: false, error: 'A coupon with this code already exists.', fieldErrors: { code: 'A coupon with this code already exists.' } }
    console.error('plan_coupon_create_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'We couldn’t save the coupon just now. Please try again.' }
  }
}

/** Switches a coupon off (no new uses) or back on. Uses already made keep their free time. */
export async function setPlanCouponDisabledAction(input: { id: string; disabled: boolean }): Promise<PlanCouponActionResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can change coupons.' }
  const parsed = z.object({ id: z.string().uuid(), disabled: z.boolean() }).safeParse(input)
  if (!parsed.success) return { ok: false, error: 'We couldn’t find this coupon. Refresh the page and try again.' }
  const coupon = await planCouponRepository.setDisabled(parsed.data.id, parsed.data.disabled)
  if (!coupon) return { ok: false, error: 'We couldn’t find this coupon. Refresh the page and try again.' }
  revalidatePath(COUPON_PATH)
  return { ok: true, message: parsed.data.disabled ? `${coupon.code} is off. Members can no longer use it.` : `${coupon.code} is on again.` }
}
