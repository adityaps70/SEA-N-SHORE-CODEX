import fs from 'node:fs'
import path from 'node:path'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

test('membership experience is reflected across profile, creator, activities, organizations and learning', () => {
  const profilePage = read('src/app/(app)/profile/page.tsx')
  const profileEditPage = read('src/app/(app)/profile/edit/page.tsx')
  const profileRepository = read('src/features/profiles/repository.ts')
  const profileMembershipCard = read('src/features/profiles/components/profile-membership-card.tsx')
  const appHeader = read('src/components/navigation/app-header.tsx')
  const phoneCreateSheet = read('src/components/navigation/create-sheet.tsx')
  const activities = read('src/app/(app)/activities/page.tsx')
  const settingsVerifications = read('src/app/(app)/settings/verifications/page.tsx')
  const learnPage = read('src/app/(public)/learn/page.tsx')
  const courseCard = read('src/features/learning/components/course-card.tsx')
  const hiringOrganization = read('src/app/(app)/hiring/organization/page.tsx')
  const organizationsPage = read('src/app/(app)/organizations/page.tsx')
  const organizationWorkspace = read('src/app/(public)/organizations/[slug]/signed-in-page.tsx')
  const organizationBranding = read('src/features/organizations/components/organization-branding-form.tsx')

  assert.match(profileRepository, /p\.persona/)
  assert.match(profileRepository, /p\.profile_intents/)
  assert.match(profilePage, /ProfileMembershipCard/)
  assert.match(profileEditPage, /ProfilePreferencesForm/)
  assert.match(profileMembershipCard, /specialization/)
  assert.match(profileMembershipCard, /institutionName/)
  assert.match(profileMembershipCard, /communityRelationship/)
  assert.match(profileMembershipCard, /\/organizations\//)

  assert.match(appHeader, /href: '\/creator'/)
  assert.match(phoneCreateSheet, /href: '\/creator'/)
  assert.match(activities, /tab === 'events'/)
  assert.match(activities, /tab === 'learning'/)

  assert.match(settingsVerifications, /Trainer verification/)
  assert.match(learnPage, /getAccessContext/)
  assert.match(learnPage, /listUserOrganizations/)
  assert.match(learnPage, /<CourseCard /)
  assert.match(courseCard, /Verified trainer/)

  assert.match(hiringOrganization, /redirect\('\/organizations'\)/)
  assert.match(organizationsPage, /Organization search results/)
  assert.match(organizationsPage, /href={'\/organizations\/' \+ organization\.slug}/)
  // Round 4: the organization page renders its logo through the shared OrganizationLogo component.
  assert.match(organizationWorkspace, /OrganizationLogo/)
  assert.match(read('src/features/organizations/components/organization-logo.tsx'), /unoptimized/)
  assert.match(organizationBranding, /unoptimized/)
  assert.ok(fs.existsSync(path.join(root, 'src/app/(app)/organizations/page.tsx')))
  assert.ok(fs.existsSync(path.join(root, 'src/app/(public)/organizations/[slug]/signed-in-page.tsx')))
  assert.ok(fs.existsSync(path.join(root, 'src/app/(app)/organizations/[slug]/team/page.tsx')))
  assert.ok(fs.existsSync(path.join(root, 'src/app/(app)/organizations/[slug]/branding/page.tsx')))
  assert.ok(fs.existsSync(path.join(root, 'src/app/(app)/organizations/[slug]/analytics/page.tsx')))
  assert.ok(fs.existsSync(path.join(root, 'src/app/(app)/creator/page.tsx')))
})
