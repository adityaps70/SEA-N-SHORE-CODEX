'use server'

import { revalidatePath } from 'next/cache'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { networkMemberActions, type NetworkMemberActionResult } from './member-actions'
import { connectionActionSchema, targetProfileSchema } from './schemas'

export type NetworkActionResult = { ok: true } | { ok: false; error: string }

function revalidateNetworkSurfaces() {
  revalidatePath('/network')
  revalidatePath('/home')
  revalidatePath('/notifications')
}

/**
 * The signed-in member runs the shared action (member-actions.ts); the website's pages are refreshed on success. The
 * id is checked first, so a malformed one never resolves the member or reaches the service.
 */
async function asMember(
  id: { targetId: string } | { connectionId: string },
  run: (actorId: string) => Promise<NetworkMemberActionResult>,
): Promise<NetworkActionResult> {
  if ('targetId' in id && !targetProfileSchema.safeParse(id).success) return { ok: false, error: 'Invalid member.' }
  if ('connectionId' in id && !connectionActionSchema.safeParse(id).success) return { ok: false, error: 'Invalid connection request.' }
  let result: NetworkMemberActionResult
  try {
    const user = await requireAwsUser()
    result = await run(user.id)
  } catch {
    return { ok: false, error: 'We could not update this relationship. Please try again.' }
  }
  if (!result.ok) return { ok: false, error: result.error }
  revalidateNetworkSurfaces()
  return { ok: true }
}

export async function followProfile(targetId: string) {
  return asMember({ targetId }, (actorId) => networkMemberActions.follow(actorId, targetId))
}

export async function unfollowProfile(targetId: string) {
  return asMember({ targetId }, (actorId) => networkMemberActions.unfollow(actorId, targetId))
}

export async function sendConnectionRequest(targetId: string) {
  return asMember({ targetId }, (actorId) => networkMemberActions.sendConnectionRequest(actorId, targetId))
}

export async function cancelConnectionRequest(connectionId: string) {
  return asMember({ connectionId }, (actorId) => networkMemberActions.cancelConnectionRequest(actorId, connectionId))
}

export async function acceptConnectionRequest(connectionId: string) {
  return asMember({ connectionId }, (actorId) => networkMemberActions.acceptConnectionRequest(actorId, connectionId))
}

export async function declineConnectionRequest(connectionId: string) {
  return asMember({ connectionId }, (actorId) => networkMemberActions.declineConnectionRequest(actorId, connectionId))
}

export async function removeConnection(connectionId: string) {
  return asMember({ connectionId }, (actorId) => networkMemberActions.removeConnection(actorId, connectionId))
}

export async function blockProfile(targetId: string) {
  return asMember({ targetId }, (actorId) => networkMemberActions.block(actorId, targetId))
}

export async function unblockProfile(targetId: string) {
  return asMember({ targetId }, (actorId) => networkMemberActions.unblock(actorId, targetId))
}
