import { createMediaReadUrl } from '@/lib/aws/storage'

/** Signed profile photo links by key. A photo that can't be signed is left out: the initials show instead. */
export async function signedAvatarUrls(people: ReadonlyArray<{ key: string; avatarPath: string | null }>): Promise<Map<string, string>> {
  const signed = await Promise.all(people.map(async ({ key, avatarPath }) => {
    if (!avatarPath) return null
    const url = await createMediaReadUrl(avatarPath).catch(() => null)
    return url ? [key, url] as const : null
  }))
  return new Map(signed.filter((entry) => entry !== null))
}
