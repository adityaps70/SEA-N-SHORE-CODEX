# Mobile app: parity contract (website → app), items A1–H4

Written 24 Dec 2026 from the owner's finish plan ("Sea N Shore app: finish the app to match the website", server
part) and the live code on `feat/aws-native-phase-0-1` after batches 4–8. The mobile session builds from this
document; the server PRs implement it one part at a time (A–H; I needs no server work). Where this document and the
plan differ, the live code decided and the difference is listed under **Plan vs code** at the end.

Revised 24 Dec 2026 against the built parts A–H (all merged for trial) and the owner's answers to the open questions.

Revised 25 Dec 2026 with the last app gaps from the mobile session (B3, B4, B5, B6, C6, F4).

## Changes since the first draft

- **25 Dec (last app gaps)** Fields and routes only added; old builds get the same answers.
  - **B3** `goals` and `professional` take the role fields (`roleDepartmentKey`, `roleKey`, `roleOtherText`,
    `cadetStageKey`, `cadetCourseKey`, `targetDepartmentKey`, `targetRoleKey`, `occupationText`, `clearRank`);
    `GET /profile` adds the saved values and `legacyRank`, and `showsRole` (false on an organisation account: hide the
    department and role questions in "Profile type & goals", as the website does).
  - **B4** `GET /taxonomy?kind=role|organization_type|country`.
  - **B5** `GET /profiles/:slug` adds `profile.memberType`, the label under the photo (own profile too).
  - **B6** New: Add your organization, `POST /profile { action: 'addOrganization', … }`.
  - **C6** Every `MobileMedia` adds `pageCount` (PDFs).
  - **F4** New: hide a recommended course (`POST`/`DELETE /learn/recommended/:courseId/dismiss`);
    `GET /learn/courses/:slug` adds `aboutTrainer` (trainer courses, other free courses only).
  - **CV** (website and `GET /profile/cv`): paragraphs keep their new lines, "₹" reads "Rs.", emojis are left out;
    "Maritime snapshot" only on Seafarer profiles. No change to the request or response.
- **Events** Paid events by format (owner, #855): online and hybrid paid events carry no website link; new
  `actions.ticketsUnavailable`. See Conventions.
- **A1** `department` is one value (the website reads the first); `region` and `certificate` repeat (20 at most);
  `joining` takes 1–365; out-of-range numbers are dropped; the list adds `profileReady`.
- **A1** `GET /jobs/:id` carries `closedReason` only with `?includeClosed=1`; cursor error rules spelled out.
- **A2** A bad job id or body answers 400 "Invalid suggestion."
- **A3** The recruiter row also shows for blocked or suspended recruiters (as on the website).
- **B** `content_blocked` on `POST /profile` is **400**, not 403. A field left out keeps its saved value; `''` or
  `null` clears it (owner).
- **B2** `identity` takes no `persona`; send `currentCompanyId` with `currentCompany` to keep the link; organization
  search has its own 60-a-minute limit (owner), a 500 for failures, and `[]` under 2 characters.
- **B3** `goals` takes `rank?`; `persona` is never null; `fullName` is the name as typed; `detailFields` values listed.
- **B5** CV is `Cache-Control: private, no-store`; heading "People similar to {full name}"; `organizations[].logoUrl`
  rule; other members' professional record only on Seafarer profiles (owner).
- **C3** 403 words: "You can’t ask to see less of your own post." (owner approved).
- **C5 + H1** Organisation profiles are left out of `people`, every section and `more` on Discover without a search;
  `totalCount` is the filtered count.
- **D1** No `tab` reads as posts; `next` on hidden/deleted is 400; 403 words "Finish setting up your profile to see
  your activity." (owner approved); hidden thumbnail and author rules; deleted `body` is the full text.
- **E1** Empty `?q=` answers `{ query: '', results: [] }`; `application.url`, `reviewNote` and `links.register` rules.
- **E2** `viewer.roleLabel` "Owner" while the member's own application is pending; `viewer` may be null; no message
  (owner); body and DELETE error rules.
- **E3** Courses: "No free courses from {name} yet." and a neutral `hiddenPaidCourses` (owner). People: `slug` may be
  null, `roleLabel` values, `total` fallback.
- **F1** `category`: any text up to 80; `recommended[].reason` may be null and the list may hold fewer than 6;
  `trailer.expiresAt` may be null.
- **F2** `reviewer` is never null (`slug` may be); `eligibility.review.id`; 400 carries `fields`; written reviews of
  blocked reviewers are hidden (owner).
- **F3** `resume` only without `q`/`category`; `resume.lesson.typeLabel`.
- **G1** People the website's cards drop are left out; card failure drops `relationship`/`canMessage`; courses lookup
  failure; hashtags page 2.
- **G2** `posts` is the tag's summary count; an unused valid tag answers 200 with zeros.
- **H1** Section with suggestions off → `people: []`; `section`/`sort` ignored on other tabs and with `q`.
- **H3** Duplicate ids count once.
- **H4** Only the first page of `GET /messages/:id` carries the read position.
- **Search** Organization posts found by the writer's name: known, out of scope (owner).
- **Open questions** All answered; the section is replaced by **Known, out of scope**.

## Conventions (unchanged from `/api/mobile/v1`)

- Every path below is under `/api/mobile/v1`. Every route takes `Authorization: Bearer <access token>` only; no
  cookie session is read. A missing or revoked sign-in is the only 401.
- Success is the route's own JSON object. Failure is `{ error: { code, message } }` (field errors add `fields`), with
  the stable codes of `features/mobile-api/http.ts`: `invalid_request` (400), `not_found` (404), `not_permitted`
  (403), `onboarding_required` (403), `content_blocked` (403; 400 on `POST /profile`, as today), `conflict` (409),
  `rate_limited` (429),
  `temporarily_unavailable` (503), `server_error` (500). `message` is always the website's own words for the case
  and is safe to show.
- **Old builds.** Only fields are added. No field is removed or renamed, and every answer stays exactly as today when
  the new query names are absent. New query names are ignored by today's server, so a new build must check that a new
  field is present before relying on it (each item says what to check).
- **Free text** travels only in POST bodies to `/posts`, `/comments`, `/messages`, `/reports`, `/profile`,
  `/support` and `/learn/answers` (the edge firewall's exact paths). Search words ride in GET query strings, as
  `GET /jobs?q=` and `GET /search?q=` already do. Every other new POST below has a strict body with no free text.
- **Paging.** New lists that page answer an opaque `next` token (Jobs keeps its `cursor` / `nextCursor`) (`null` on the last page); send it back as `?next=`.
  A token from another list or other filters answers 400 `invalid_request` with the list's "expired" words; the app
  reloads from the first page.
- Types already in use: `MobilePost` (feed.ts), `MobileAuthor`, `MobileJobSummary` (jobs.ts), `MobileEvent`
  (events.ts), `MobileCourseSummary` (learn.ts), `MobileNetworkPerson` (network.ts), `MobileSearchResult` (search.ts).
- **Paid events (owner; #855, ships with this plan).** Every `MobileEvent` and `MobileEventDetail` (events list,
  `/events/my`, D1 hosting, E3 organization events) follows one rule by `format`:
  - **In person, paid:** unchanged. `webUrl` is the website event page, `actions.buyOnWebsite` is true while tickets
    are on sale, and attending answers 409 `payment_required` "This is a paid event. Buy your ticket on the Sea N Shore
    website." with `webUrl`.
  - **Online or hybrid, paid:** `webUrl` is `''`, `actions.buyOnWebsite` is false, new `actions.ticketsUnavailable` is
    true while tickets are on sale, and attending answers 409 `conflict` "Tickets for this event aren't available in
    the app." with no link. Never show a website link or mention the website for these events.
  - **Telling a paid event when `buyOnWebsite` is false:** `pricing === 'paid'` (and `priceLabel`, e.g. the price or
    "Paid") is set on every paid event, whatever its format. When `actions.ticketsUnavailable` is true, show "Tickets
    for this event aren't available in the app." in place of a ticket button.
  - **Members who already hold a ticket** keep `viewer: { attending: true, paid: true }` and the joining link
    (`meetingUrl`) on the detail, so they join from the app. `ticketsUnavailable` is false for them.
  - Old builds: fields only added; `webUrl` stays a string. Old builds see `buyOnWebsite: false` and no button.

---

## Part A. Jobs like the website

### A1. Five tabs, location, all filters and sorting

`GET /jobs` gains the website's own query names (`features/jobs/search.ts`, `parseJobSearchParams`):

| Name | Values | Notes |
|---|---|---|
| `mode` | `for-you` \| `sea` \| `shore` \| `urgent` \| `recent` | anything else reads as `for-you`; `urgent` shows urgent jobs only; `recent` is the last 7 days |
| `sort` | `recommended` \| `best` \| `recent` \| `joining` \| `salary` | anything else reads as `recommended`; under `mode=recent`, recommended/best read as recent |
| `department` | a department key from `GET /jobs/filters` | one value (the website reads the first; an unknown key is ignored) |
| `region` | free text, 120 characters each | repeatable or comma-separated, 20 at most; the website's box: matches a job's sailing region exactly, or Worldwide |
| `joining` | 1–365 | joining within that many days; the chips send `7`, `14`, `30`, `60` |
| `certificate` | a name from `GET /jobs/filters` | repeatable or comma-separated, 20 at most |
| `experience` | 0–70 | years |
| `salaryMin`, `salaryMax` | ≥ 0 | |
| `verified`, `easyApply`, `urgent` | `1` | |
| `postedWithin` | 1–365 | days (the website has it; the plan did not name it) |

Already accepted: `q`, `rank` (repeatable or comma-separated), `vesselType`, `cursor`. Every value but `region` is
100 characters at most (per comma part); a number out of range is dropped silently, as on the website.

- **None of the new names sent:** today's answer, exactly (`{ jobs, nextCursor }`, newest live jobs, 20 a page).
- **Any new name sent:** the website's Jobs list for this member (`getJobsDiscovery`, same order and hiding):

```ts
{
  jobs: MobileJobListItem[]
  applied: MobileJobListItem[]   // "Applied (n)": page 1 of a ranked list only, else []
  count: number                  // the website's "{n} matching opportunities": jobs on this page, not a total
  mode: 'for-you' | 'sea' | 'shore' | 'urgent' | 'recent'
  sort: 'recommended' | 'best' | 'recent' | 'joining' | 'salary'
  sortLabel: string              // "Recommended" | "Best match" | "Newest first" | "Joining soonest" | "Highest salary"
  canDismiss: boolean            // the website shows "Not interested" on this list (ranked lists only)
  profileReady: boolean          // false: "Complete your Maritime Passport for smarter recommendations."
  nextCursor: string | null      // send back as ?cursor=, as today; null after page 50
}
type MobileJobListItem = MobileJobSummary & {
  viewer: { saved: boolean; applied: boolean }
  easyApply: boolean
  /** The website lists closed jobs labelled; null while open. */
  closedReason: 'apply_by_passed' | 'joining_passed' | null
}
```

- A closed job opens with `GET /jobs/:id?includeClosed=1` (without it, closed jobs still answer 404 as today). The
  answer's `job` then also carries `closedReason` (null while open); without `includeClosed` the field is absent.
- Errors: 400 `invalid_request` "Shorten your search and try again." (q over 120), "Clear the filters and try
  again." (a filter value too long), "This page of jobs has expired. Pull to refresh." (a broken `cursor`, or past
  page 50), "The filters changed. Pull to refresh." (a cursor from other filters, or one from the newest-first list
  sent to this list).
- Words: "{n} matching opportunity/opportunities"; "No roles match these filters yet." / "No maritime roles are live
  yet."; "Top picks for you" / "Recently posted" / "Jobs for you"; "Show {n} results"; joining chips "Any date",
  "7 days", "14 days", "30 days", "60 days".
- New build check: the answer has `sortLabel`.

`GET /jobs/filters` adds (today's `ranks` and `vesselTypes` unchanged; each rank also gains `departmentKey`):

```ts
{
  departments: { value: string; label: string; domain: 'sea' | 'shore' }[]
  certificates: string[]
  sortOptions: { value: string; label: string }[]
  joiningWindows: [7, 14, 30, 60]
  modes: { value: string; label: string }[]
}
```

There is no regions list: the website's region is a typed box.

### A2. Count, sort label, Save and Not interested on each row

- Count, sort label and `viewer.saved` / `viewer.applied`: in A1. Save stays `GET`/`POST /jobs/:id/save`.
- **New** `POST /jobs/:id/not-interested` `{ dismissed: boolean }` → `{ jobId, dismissed }`.
  - `dismissed: true` hides the job from ranked lists (180 days) on the website too; `false` is Undo.
  - Errors: 400 "Invalid suggestion." (a bad job id or body); 500 "We could not hide this suggestion. Please try
    again." / "We could not undo that. Please try again."
  - Words after dismissing: "We won’t show {title} in Jobs for you." with Undo. Offer it only when the list says
    `canDismiss: true`.

### A3. Similar jobs, company link, Message recruiter

- `GET /jobs/:id` adds `similarJobs: MobileJobSummary[]` (4 at most, live jobs, `match: null`; `[]` when they
  cannot be read). Heading: "Similar jobs". The organization's slug is already in `organization.slug`.
- `GET /jobs/applications`: each application adds `recruiter: { profileId: string; canMessage: boolean } | null`.
  `canMessage` is true only for an accepted connection (a blocked or suspended recruiter still has the row, as on
  the website). Menu row "Message recruiter"; when `canMessage` is false the
  row shows "Connect first" and "You can message accepted connections only." Messaging uses the existing
  `POST /messages/conversations { targetProfileId }`.

---

## Part B. Edit your whole profile

All edits are `POST /profile` with an `action` (the firewall's relaxed path). Errors for every action: 400
`invalid_request` with `fields` (the website's field words; "Invalid change." for a body of the wrong shape), 400
`content_blocked` (the safety check's words; 400 as `headline` and `about` answer today, not 403), 403
`onboarding_required` "Finish your profile on the website first.", 500 `server_error` "We could not save this
section. Please try again." unless stated.

**Leaving a field out (owner).** In `identity`, `professional` and `goals`, an optional field the app leaves out keeps
its saved value; `''` or `null` clears it. In `identity` and `goals` a `rank` that is not sent stays as saved;
`professional` always takes `rank`.

### B1. Cover photo

- `POST /profile/photo-upload` `{ mimeType, size, kind?: 'avatar' | 'cover' }` (avatar when `kind` is missing) →
  `{ upload: { uploadUrl, storagePath, maxBytes } }`.
- `POST /profile` `{ action: 'cover', storagePath }` (the member's own cover upload only) and
  `{ action: 'removeCover' }` → `{ profile }` as the photo actions answer.
- `GET /profile` adds `coverUrl: string | null`.
- Limits and words: JPG, PNG or WebP, 5 MB, file contents checked. "Please upload a JPG, PNG or WebP image.",
  "Image must be 5 MB or smaller.", "This file is not a real JPG, PNG or WebP image. Choose another image.",
  "We could not upload this image. Please try again.", "We could not remove this image. Please try again." The cover
  is 4:1 (1584×396).

### B2. Name, location, organization, contact visibility

- `POST /profile` `{ action: 'identity', fullName, headline, location?, currentCompany?, currentCompanyId?, rank?,
  contactVisibility: 'private' | 'members' | 'public', roleDepartmentKey?, roleKey?, roleOtherText? }`.
  The username is not part of it (it stays `action: 'username'`), nor is the profile type (that is `goals`).
  `currentCompany` sent without `currentCompanyId` saves the name as text and drops the organization link; send both
  to keep it. Left out, both stay as saved.
- **New** `GET /profile/organization-search?q=` (2–80 characters; shorter answers `organizations: []`) → `{ query,
  organizations: [{ id, slug, name, logoUrl, verified, type, location }] }` (8 at most; `logoUrl` absolute, a verified
  organization's logo only, else null). The app's own limit of 60 searches a minute, counted apart from the
  website's (owner): 429 `rate_limited` (with `Retry-After: 60`) "You searched a lot in the last minute. Wait a moment
  and try again, or keep typing the name and save it as text." 500 "We could not search organizations right now. You
  can keep typing the name and save it as text."
- `GET /profile` adds `fullName` (the name as the member typed it), `location`, `currentCompany`,
  `currentOrganization` (`{ id, slug, name } | null`), `rank`, `contactVisibility`, `persona` (never null: a profile
  from before profile types reads as the website maps it), `roleDepartmentKey`, `roleKey`, `roleOtherText`.
- Limits and words: name 2–120 "Add your full name."; headline 4–160 "Add a professional headline."; location 120;
  organization 160; rank 100; contact visibility labels "Private" / "Members only" / "Public"; "We could not check
  the organization you chose. Please try again."

### B3. Skills, professional record, profile type and goals

- `{ action: 'about', summary, skills?: string[] }`: 20 skills at most, 1–80 characters each. **Without `skills`
  the member's skills are kept** (old builds send only `summary`). The website stores skills joined by commas, so a
  skill containing a comma comes back as two.
- `{ action: 'professional', rank, currentVessel?, sailingExperienceYears?, vesselTypes?, tradingAreas?,
  availableFrom?, openToShoreCareer? }`: Seafarer profiles only, else 403 `not_permitted` "Maritime experience is
  available only for Seafarer profiles." Words: "Add your current or most recent rank.", "Enter a valid date.",
  "Pick a date within the next three years."
- `{ action: 'goals', persona, profileIntents: string[], currentCompany?, currentCompanyId?, rank?, specialization?,
  institutionName?, communityRelationship? }`: "Choose the option that best describes you.", "Choose at least one
  thing you want to do on Sea N Shore.", failure "We could not save your profile type and goals. Please try again."
- `GET /profile` adds `skills`, `currentVessel`, `sailingExperienceYears`, `vesselTypes`, `tradingAreas`,
  `availableFrom`, `openToShoreCareer`, `profileIntents`, `specialization`, `institutionName`,
  `communityRelationship`, and `detailFields: ('rank' | 'company' | 'institution' | 'relationship' |
  'specialization')[]` (the persona's extra fields, as the website shows them) and
  `canEditProfessional: boolean`. Maritime Match reads the profile when asked, so a saved change shows at once.
- **Role pickers (25 Dec).** `goals` and `professional` also take `roleDepartmentKey?`, `roleKey?`, `roleOtherText?`,
  `cadetStageKey?`, `cadetCourseKey?`, `targetDepartmentKey?`, `targetRoleKey?`, `occupationText?` (keys from
  `GET /taxonomy?kind=role`; `''` or `null` clears) and `clearRank?: boolean`.
  - None of them sent: nothing changes (old builds). Any of them sent: the website's role picker runs for the
    profile type being saved (`goals`: the `persona` sent; `professional`: always Seafarer), and the role fields left
    out keep their saved value. A saved department the profile type can't pick reads as empty; a saved rank text the
    list recognises fills an empty pick (as the website's forms open). A `roleKey` sent without
    `roleDepartmentKey` takes its own department, and a `roleKey` cleared without it clears the department too (the
    same for `targetRoleKey`).
  - Which fields each profile type keeps (the website's rules; the others are cleared when the picker runs):
    Seafarer: Department → Rank, required. Shore Professional, Recruiter / HR, Trainer / Instructor: Department →
    Role, optional. Student / Cadet: `cadetStageKey` (required), `cadetCourseKey` (pre-sea only), `targetDepartmentKey`
    and `targetRoleKey` (required). Seafarer Family, Maritime Enthusiast, Other: `occupationText` only (120), and
    `clearRank: true` removes the saved rank text from next to the name.
  - An "Other (type your own)" role needs `roleOtherText` (2–60).
  - The picked rank's label (or the typed "Other" text) becomes `rank`, shown next to the name, so `professional`
    needs no `rank` when the role fields are sent (without them `rank` is still required).
  - `professional` keeps only the Seafarer fields (the website's Maritime experience card has only the rank picker);
    the others are accepted and change nothing. On an organisation account `goals` ignores the role fields (the
    website shows none there).
  - Words (400 with `fields`): "Choose your current or most recent rank.", "Choose your role.", "Choose a department
    from the list.", "Choose a rank from the list." / "Choose a role from the list.", "Type your rank." / "Type your
    role.", "Keep this to 60 characters or fewer.", "Choose your current stage.", "Choose a course from the list.",
    "Choose the job role you are working towards.", "Keep your occupation to 120 characters or fewer."
  - Labels: "Department" ("Department (function)" for Shore Professional), "Current or most recent rank" (Seafarer)
    / "Role", "Current stage", "Course", "Target department", "Target job role (rank / role)", "Occupation / role
    (optional)" with "For example: Web developer. Shown on your profile.", and the tick-box "Remove “{legacyRank}”
    from next to my name" (offer it for profile types without a rank list when `legacyRank` is set). For a Seafarer
    with `legacyRank` set: "Saved as “{legacyRank}”. Pick it from the list so jobs can match you."
- `GET /profile` adds `cadetStageKey`, `cadetCourseKey`, `targetDepartmentKey`, `targetRoleKey`, `occupationText`
  (all `string | null`) and `legacyRank: string | null` (the saved rank text when no rank was picked from the list).
- `GET /profile` adds `showsRole: boolean`: false on an organisation account, true otherwise. When false, "Profile type &
  goals" shows no department or role questions (the website shows none there), and `goals` ignores role fields sent.

### B4. Experience and certificate forms

- **New** `GET /taxonomy?kind=vessel|certificate|rank` → `{ kind, options: string[] }` (the website's suggestion
  lists; typed text is still accepted). Other kinds: 400 "Choose vessel, certificate or rank."
- Experience and certificate entries already round-trip every field through `GET`/`POST /profile`.
- **25 Dec, new kinds** (objects, not `options`; the three kinds above are unchanged):
  - `GET /taxonomy?kind=role` → `{ kind: 'role', personas: [{ key, label, picksRole }], departmentsByPersona:
    { [persona]: departmentKey[] }, departments: [{ key, label, domain: 'sea' | 'shore', roles: [{ key, label, other }]
    }], cadetStages: [{ key, label }], cadetCourses: [{ key, label }], otherRoleTextMax: 60, occupationTextMax: 120 }`
    (the lists `GET /onboarding` sends; ranks the admins added are included, hidden ones left out). An empty
    `departmentsByPersona` list means that profile type types an occupation instead. A Student / Cadet's target role
    uses the same departments.
  - `GET /taxonomy?kind=organization_type` → `{ kind: 'organization_type', groups: [{ id, label, types: [{ code,
    label }] }] }` (B6's type list, in the website's groups: "Shipping & maritime", "Wellbeing & support", "Education &
    training", "Public sector & associations", "Technology & other").
  - `GET /taxonomy?kind=country` → `{ kind: 'country', countries: [{ code, name }] }` (two-letter codes).
  - New build check: the answer has `departments`, `groups` or `countries`.

### B5. Profile completion, Download CV, fuller profile page

- `GET /me` adds `completion: { percent: number; hint: string | null } | null` (null until onboarding is done).
  Banner: "Complete your profile · {percent}%" with the hint; hidden at 100%. Closing it is kept on the phone.
- **New** `GET /profile/cv` → the PDF (`application/pdf`, `Content-Disposition: attachment;
  filename="{username}-maritime-cv.pdf"`, `Cache-Control: private, no-store`). 403 `onboarding_required` "Finish
  your profile on the website first."; 500 `server_error` when the PDF cannot be made. (25 Dec) The PDF keeps the
  About text's paragraphs, writes "₹" as "Rs.", leaves emojis out, and shows "Maritime snapshot" on Seafarer
  profiles only (past sea jobs stay under Career experience), the same file as the website's Download CV.
- `GET /profiles/:slug` adds `profile.availableFrom`, `profile.openToShoreCareer`,
  `organizations: [{ slug, name, logoUrl, verified, roleLabel, relation: 'manages' | 'works_at' }]` (headings "Owns
  or manages" / "Works at"; `logoUrl` absolute, a verified organization's logo only, else null; `[]` when they cannot
  be read) and `similarPeople: MobileNetworkPerson[]` (5 at most, someone else's profile only, `[]` while people
  suggestions are off or when they cannot be read; heading "People similar to {full name}").
- **25 Dec** `GET /profiles/:slug` adds `profile.memberType: string`, the label under the photo on the website (the
  profile type, e.g. "Seafarer" or "Shore Professional"; an older profile's own identity or type label). Sent on every
  profile, the member's own included.
- **Professional record (owner).** On someone else's profile, `GET /profiles/:slug` fills the Maritime experience
  fields (`rank`, `currentVessel`, `sailingExperienceYears`, `vesselTypes`, `tradingAreas`, `availableFrom`,
  `openToShoreCareer`) only for Seafarer profiles (persona seafarer, or no persona and profile type seafarer), as the
  website shows that card only there. For other profile types the keys stay, with empty values (`null`, `[]`,
  `false`), so old builds keep working. The member's own profile (`GET /profile`, `/me`, or their own slug) is
  unchanged. People cards (search, network, mentions, feed) keep `rank` for every profile type, as the website's
  cards do. Show the card only for Seafarer profiles; do not decide it from `rank`.

### B6. Add your organization (25 Dec)

The website's "I just work there" form in the organization picker (profile forms and onboarding): it adds a basic,
unclaimed organization page the member can then link.

- `POST /profile` `{ action: 'addOrganization', name, organizationType, location, country, website? }` →
  `{ organization: { id, slug, name, logoUrl, verified } }`. It carries free text, so it rides the profile text path.
  It also works before onboarding is finished (the onboarding form offers it). Then link it as today: `identity` or
  `goals` with `currentCompany` (the name) and `currentCompanyId` (the id), or onboarding's `currentCompanyId`.
- Rules (the website's): name 2–160 (spaces collapsed); `organizationType` a `code` from
  `GET /taxonomy?kind=organization_type`; `location` "City, Country", 2–120; `country` required, a code from
  `GET /taxonomy?kind=country`; `website` optional, 320 ("company.com" is saved as "https://company.com"). A name any
  organization already has (any case) is refused. 5 new organizations a member a day. `logoUrl` is null for a new
  page (absolute, and only a verified organization's, for `existing`).
- Errors: `error.reason` tells them apart.
  - 400 `invalid_request`, reason `invalid`, with `fields` (`name`, `organizationType`, `location`, `country`,
    `website`): "Please correct the highlighted information and try again." Field words: "Enter the organization name
    using at least 2 characters.", "Keep the organization name to 160 characters or fewer.", "Choose the type or
    industry that fits best.", "Enter the city and country, for example Mumbai, India.", "Keep the location to 120
    characters or fewer.", "Choose the country.", "Choose a country from the list.", "Enter the website address, for
    example company.com.", "Keep the website address to 320 characters or fewer."
  - 409 `conflict`, reason `duplicate_name`, with `fields.name` and `existing: { id, slug, name, logoUrl, verified }`
    (when Sea N Shore lists it): "{name} is already on Sea N Shore. Choose it instead of adding it again." Button
    "Use {name} instead" links `existing`.
  - 409 `conflict`, reason `in_review`: "An organization with this name is already waiting for Sea N Shore review.
    Type the name without choosing from the list for now."
  - 429 `limit_reached`, reason `daily_limit`: "You can add up to 5 organizations a day. Try again tomorrow, or type
    the name without choosing from the list."
  - 500 `server_error`, reason `failed`: "We could not add this organization. Check your connection and try again."
  - A body of the wrong shape: 400 "Invalid change." (no `reason`), as for every action.
- Words: "Add your organization"; "This creates a basic, unclaimed page your colleagues can link to. Nobody manages it
  and it cannot post jobs, events or courses until someone who runs the organization claims it and Sea N Shore
  verifies them."; labels "Organization name", "Type or industry" ("Choose a type…"), "City and country" ("Mumbai,
  India"), "Country" ("Choose the country"), "Website (optional)" ("company.com"); buttons "Cancel", "Add and link"
  ("Adding…").
- Old servers answer 400 "Invalid change.": offer the form only when `GET /taxonomy?kind=organization_type` answers
  200 with `groups`.

---

## Part C. Posts and feed

### C1. Post as an organization

- **New** `GET /posts/publishers` → `{ organizations: [{ id, slug, name, logoUrl }] }`, sorted by name; `[]` for a
  member who manages no page.
- `POST /posts` adds `companyId?: string` (with or without `groupId`).
  - 400 "Choose who this post is from again." (not a valid id)
  - 403 `not_permitted` "You can no longer post for this organization. Choose "Yourself" under "Post as", or ask an
    organization admin for a content role."
  - The 201 answer's `post.organization` is the organization.
- **Old servers ignore `companyId` and post as the member.** Offer "Post as" only when `GET /posts/publishers`
  answers 200 with at least one organization.
- Words: "Post as", "Yourself"; "Shown as {name} in the feed and on its organization page. Your name stays on record
  as the author."; "We could not load the organizations you post for. You can still post as yourself."

### C2. Topic tags and saved drafts

No server change. The website appends the tags to the text as `"\n\n#a #b"` (5 at most; letters, digits, `_` and
`-`; field limit 160, placeholder "Safety, SIRE 2.0, Careers"), checked as "Keep the post, including topic tags,
within 5000 characters." Drafts stay on the device. Send `audience` explicitly: the website composer starts at
`anyone`, while the server's default for a missing `audience` stays `members` for old builds.

### C3. Show less like this

- **New** `POST /posts/:id/feedback` `{ kind: 'show_less' }` → `{ recorded: true }`.
  - 400 "Invalid post." (a bad id or body); 404 "This post isn’t available." (not visible to the member); 403
    `not_permitted` "You can’t ask to see less of your own post." (the member's own post or one they may delete; new
    words, owner approved: the website never offers the item there); 503 `temporarily_unavailable` "We could not save
    that. Please try again."
- Where: Home, only when the page says `modeSwitch: true` (the ranked feed), on posts with `viewer.owns` and
  `viewer.canDelete` both false. ⋯ menu order for others' posts: "Why am I seeing this?" (when `reasons` is not
  empty), "Show less like this", "Mute {name}", "Hide post", "Unfollow {name}", "Report post".
- After: the card reads "Thanks. You'll see fewer posts like this." / "Posts from {organization or author name}
  and on this topic will show up less in Top for you."

### C4. Who can see a post, and "Posted by"

- Every `MobilePost` adds `audience: 'anyone' | 'members'` (top level only). Icon labels: "Anyone can see this
  post" / "Only Sea N Shore members can see this post"; no icon on community posts (`group` set).
- **Organization posts.** For a member who neither owns the post nor may edit or delete it, `author` carries the
  organization: `{ id: <organization slug>, slug, fullName: <organization name>, avatarUrl: <logo>, headline: null,
  rank: null, currentOrganization: null }`. The poster and those who may edit or delete still get the real person,
  so the app shows "Organization · Posted by {name}" / "Organization · Posted by you" from `viewer.owns`,
  `viewer.canEdit` and `viewer.canDelete`, and "Organization" otherwise. The original inside a repost always carries
  the organization. Covers every route that returns posts.
- Server PR: C4, shipped first and on its own.

### C5. People you may know in the feed

No new route: `GET /network?tab=discover` gives the people. On Discover without a search (`q` empty) the server now
leaves organisation profiles out of `people`, every section and `more` (H1), as every website suggestion row does;
`totalCount` is the filtered count. Discover with a search, and the other tabs, are unchanged (the website's search
results list organisations too). The website places the row after every 8th post (after posts 8,
16, 24…), 10 people visible, Home only. Words: "People you may know", "See all", "Dismiss {name} suggestion",
"You’ve seen everyone we can suggest for now" / "New members join every week. Invite colleagues you have sailed or
worked with, or search for someone you know.", "Connection request sent to {name}.", "{name} removed from your
suggestions."

### C6. PDF page count (25 Dec)

- Every `MobileMedia` (feed, post, profile, organization, hashtag and saved lists: every route that returns posts)
  adds `pageCount: number | null`: for a document (PDF), the page count saved with the post; null for photos,
  videos and documents saved without one. Words: "{title} · {n} page(s)", "{p} / {n}".
- It is the number the website shows, read with the post (no extra work on the feed). Old builds ignore it.

---

## Part D. My Activities

### D1. Posts, Comments, Jobs applied, Events, Learning, Hidden, Recently deleted

- **New** `GET /activities?tab=posts|comments|hidden|deleted[&next=]` (no `tab`: posts, as on the website):

```ts
// tab=posts: the member's own posts (organization and community posts included), newest first, 20 a page
{ tab: 'posts', posts: MobilePost[], next: string | null }
// tab=comments: posts the member commented on, by their latest comment, 20 a page
{ tab: 'comments', items: { post: MobilePost; comments: { id: string; body: string; createdAt: string }[] }[], next: string | null }
// tab=hidden: 50 at most, newest hide first, no paging
{ tab: 'hidden', posts: { id: string; body: string; isRepost: boolean; createdAt: string; hiddenAt: string;
    author: MobileAuthor; organization: { slug: string; name: string; logoUrl: string | null } | null;
    thumbnail: { url: string; kind: 'image' | 'video' } | null }[], next: null }
// tab=deleted: posts the member deleted themself whose 30 days have not run out; all of them, no paging
{ tab: 'deleted', posts: { id: string; category: string; categoryLabel: string; body: string; deletedAt: string;
    recoverableUntil: string }[], next: null }
```

- Unhide: `POST /posts/:id/hide { hidden: false }`. Restore: `POST /posts/:id/restore`. Both exist.
- Hidden posts: on an organization post `author` carries the organization (C4 shape); on a person's post `author`
  has `headline`, `rank` and `currentOrganization` null. `thumbnail` is always a picture: a photo's signed CDN address
  (`kind: 'image'`) or a video's poster frame (`kind: 'video'`); null when neither exists.
- Deleted posts: `body` is the full text; the app cuts it at 700 characters and adds "…", as the website does.
- Jobs applied: `GET /jobs/applications`. Learning: `GET /learn/courses` → `myCourses` (free courses only).
- Events: `GET /events/my` adds `hosting: MobileEvent[]` (the website's first 6; drafts and cancelled events
  included, as the website lists them). "Manage hosted events" opens the website.
- Errors: 400 "Choose posts, comments, hidden or deleted." (another tab); 400 "The next page request was invalid."
  (a bad `next`, one from another tab, or any `next` on hidden or deleted); 403 `onboarding_required` "Finish
  setting up your profile to see your activity." (new words, owner approved; the website redirects to onboarding).
- Words: tabs "Posts", "Comments", "Jobs Applied", "Events", "Learning", "Hidden Posts", "Recently Deleted";
  deleted card "Deleted: {date}", "Recoverable until: {date}", "Restore post", "Only posts you deleted yourself can
  be restored here.", "Post restored.", "This post can no longer be restored."; hidden "Posts you hid stay out of
  your feed and organization pages. Unhide one to see it there again.", "Unhide", "This post is back in your
  feed."; empty states as `app/(app)/activities/page.tsx` (e.g. "No recently deleted posts." / "Posts you delete
  yourself remain recoverable here for 30 days before they are permanently removed.").

---

## Part E. Organizations

### E1. Your organizations and the Organizations page

- **New** `GET /organizations`:

```ts
{
  pages: { slug: string; name: string; logoUrl: string | null; verified: boolean; roleLabel: string;
    waitingRequests: number; manageUrl: string }[]
  application: { name: string; status: 'pending' | 'changes_requested' | 'rejected' | 'suspended';
    reviewNote: string | null; url: string } | null
  requests: MobileAccessRequest[]
  following: { slug: string; name: string; logoUrl: string | null; verified: boolean }[]
  discover: { slug: string; name: string; logoUrl: string | null; tagline: string | null; type: string | null;
    headquarters: string | null; verified: boolean; followers: number; following: boolean; reason: string | null }[] | null
  links: { register: string }
}
type MobileAccessRequest = {
  id: string
  organization: { slug: string; name: string; verified: boolean }
  requestedRole: string; requestedRoleLabel: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  statusLabel: string          // "Waiting for the organization" | "With Sea N Shore" | "Approved as {role}" | "Not approved" | "Withdrawn"
  requestedAt: string; reviewedAt: string | null
  reviewerNote: string | null
  canWithdraw: boolean
}
```

  `discover: null` means suggestions could not be loaded ("Suggestions could not be loaded right now. Reload the page
  to try again."). Manage, Register and the plan open the website; the app has no management screens.
  `application`: `reviewNote` is null while `pending`; `url` is the website's `/organizations#update-application`
  when changes were requested or it was not approved, else the organization's page. `links.register` is the
  website's `/organizations?register=1#update-application`. All links are absolute.
- **New** `GET /organizations?q=` (search; trimmed, 100 characters) → `{ query, results: [{ slug, name, type,
  verified, unclaimed, requestState: 'none' | 'pending' | 'member' }] }` (20 at most; `results: []` under 2
  characters, `?q=` empty included: "Enter at least 2 characters to search.").
- Words: "You are not part of an organization yet. Find the one you work with below and request access, or register it
  if it is not on Sea N Shore."; "You are not following any organizations yet. Open an organization and choose Follow
  to see its updates."; "You already follow every verified organization we can suggest. Use search to find more.";
  "No organization matches “{q}”. Check the spelling or try a shorter name. If it is not on Sea N Shore yet,
  register it below."

### E2. Request to join, and withdraw a request

- `GET /organizations/:slug` adds `viewer: { roleLabel: string | null; pendingRequest: { id: string;
  requestedRole: string } | null } | null` (null when it could not be read). `roleLabel` is the member's role there,
  or "Owner" while their own application for this organization is being checked. Header: no button when `roleLabel`
  is set; else "Request to join", "See your request" (pending), "Claim this page" (unclaimed; opens the website).
- **New** `POST /organizations/:slug/access-request` `{ role }` (strict; roles `member`, `recruiter`,
  `administrator`, `lms_manager`, `event_manager`, `content_manager`, `analyst`; `member` when missing or when the
  body is empty) → 201 `{ request: MobileAccessRequest }`. **No message (owner):** the website's optional message
  stays out of the app; this path carries no free text.
  - 415 "Send the request as JSON." (a body that is not JSON)
  - 400 "Check the organization access request and try again."
  - 404 "This organization could not be found. Search again and choose an existing organization."
  - 409 `conflict`: "You already have a request waiting for this organization and role. You can follow it under
    "Your requests"." / "You are already linked to this organization. Open it from "Your organizations"." / "Nobody
    manages this organization page yet, so nobody could approve a request. If you own or manage it, claim the page
    instead."
  - 500 "We could not submit the organization access request. Please try again."
  - After: "Sent to the owner and administrators of {name}. Their decision appears under “Your requests”."
- **New** `DELETE /organizations/:slug/access-requests/:requestId` → `{ request: MobileAccessRequest }` (status
  `cancelled`).
  - 400 "This request link is invalid. Reload the page and try again." (`requestId` is not an id)
  - 404 "This request could not be found. It may have been withdrawn. Reload the page to see the latest requests."
    (also when the request belongs to another organization than `:slug`)
  - 409 "Only requests that are still waiting can be withdrawn. Reload the page to see the latest status."
  - 500 "We could not save this change. Check your connection and try again."
- Asking Sea N Shore to step in on a request stays on the website (it needs a typed reason).

### E3. Events, Courses and People tabs

- **New** `GET /organizations/:slug/events` → `{ events: MobileEvent[] }` (upcoming, 30 at most). Empty: "{name}
  has no upcoming events."
- **New** `GET /organizations/:slug/courses` → `{ courses: MobileCourseSummary[], hiddenPaidCourses: boolean }`
  (free recorded courses only, as everywhere in the app). `hiddenPaidCourses: true` means the organization has
  published courses the app does not show (paid courses, and free live or hybrid ones). Empty list: "{name} has not
  published any courses yet." when `hiddenPaidCourses` is false; "No free courses from {name} yet." when it is true
  (owner). Never mention the website, a price or a way to buy for these courses (app store rules).
- **New** `GET /organizations/:slug/people` → `{ total: number; people: { slug: string | null; fullName: string;
  headline: string | null; avatarUrl: string | null; roleLabel: 'Team · Owner' | 'Team · Administrator' |
  'Team member' | null }[] }` (60 at most; blocked members either way and inactive accounts left out; `slug` null:
  show the name without a link; `roleLabel` null: a member who lists the organization; `total` is the website's
  "People (n)", or the list's length when the count cannot be read). Intro: "The team on Sea N Shore and members who
  list {name} as their current organization."; empty "Nobody lists {name} as their organization yet."; missing headline "Maritime
  professional".
- Errors for all three: 404 "This organisation isn’t available."; 500 "{Events|Courses|People} could not be loaded
  right now. Reload the page to try again."

---

## Part F. Learn

### F1. Categories, recommended, fuller course page

- `GET /learn/courses` takes `category` (the chips send one of the website's list; any text up to 80 characters is
  accepted, as an old website link is; over 80: 400 "No published courses match these filters yet.") and adds
  `categories: string[]` (Deck, Engine, Tankers, LNG/LPG, Offshore, SIRE 2.0, Safety, Incident Investigation, Maritime Law, Leadership,
  Human Factors, Shore Careers, Mental Health, Exams & Assessments; a sent `category` not in the list is added at the
  end) and `recommended: (MobileCourseSummary & { reason: string | null })[] | null` (only without `q` and
  `category`; null while course suggestions are off or when they cannot be read; the website's 6 less the courses the
  app does not show, so it can hold fewer). With `category`, `myCourses` is `[]` (as with `q`). Words: "Recommended
  for you" / "From your certificates, rank and what members in your rank are taking."; "No published courses match
  these filters yet."
- `GET /learn/courses/:slug` adds `trailer: { url: string; hlsUrl: string | null; expiresAt: string | null } | null`,
  `publisher: { kind: 'organization' | 'trainer'; slug: string; name: string; label: string } | null` ("Verified
  organization" / "Verified trainer"), `alsoTook: MobileCourseSummary[] | null` ("Learners also took", free
  recorded courses only) and `rating: { average: number; count: number } | null`. Requirements, who it is for, total
  length and learners are already sent. Play the trailer only on tap when the phone's "Use less data" is on.

### F2. Ratings and reviews

- **New** `GET /learn/courses/:slug/reviews` → `{ averageRating: number | null; reviewCount: number; reviews: { id,
  rating, body, reviewedAt, reviewer: { slug: string | null; name: string }, reply: { body, repliedAt } | null }[];
  eligibility: { canReview: boolean; reason: 'not_enrolled' | 'access_ended' | 'course_team' | 'progress' | null;
  progressPercent: number; review: { id, rating, body, status: 'pending' | 'approved' | 'rejected' | 'removed',
  updatedAt } | null } }` (20 reviews at most). `reviewer` is never null; link the name only when `slug` is set.
- **Blocked reviewers (owner).** `reviews` leaves out the whole entry (stars, name and text) of any reviewer where a
  block exists between the member and the reviewer, either way. If the block check fails, `reviews` is `[]`.
  `averageRating` and `reviewCount` stay the website's, so `reviewCount` can be more than the reviews listed: when
  `reviewCount` > 0 and `reviews` is empty, show the average and count without a list.
- Write: `POST /learn/answers` `{ action: 'review', slug, rating: 1–5, body?: string (2,000 at most) }` →
  `{ review }` (the same shape as `eligibility.review`).
  - 400 "Check your rating and try again." (a body of the wrong shape)
  - 400 with `fields` (`rating`, `body`): "Choose from 1 to 5 stars." / "Your review can be at most 2,000 characters."
  - 403 `not_permitted`: "Only learners enrolled in this course can rate it." / "People who run this course can’t
    rate it." / "Your access to this course has ended, so you can’t rate it now." / "You can rate this course once
    you’ve completed at least 20% of it."
  - 403 `content_blocked`; 404 "This course isn’t available in the app."; 500 "We could not save your rating.
    Please try again."
- Words: hide the form for `course_team` and `not_enrolled`; "You can rate this course once you’ve completed 20% of
  it. You’re at {n}%."; "Waiting for approval. Sea N Shore checks every review before it appears on the course page.
  This usually takes a day or two."; "Published" / "Not published" / "Removed". No reviews section at 0 reviews.

### F3. Resume, filters, announcements, discussion

- `GET /learn/courses` adds `resume: { slug, title, kind: 'next' | 'all_done' | 'waiting', lesson: { id, title,
  typeLabel } | null, position: number | null, total: number | null, opensAt: string | null } | null` (the website's
  resume card; only without `q` and `category`; null when there is nothing to resume, when it cannot be worked out,
  or when that course is not in the app), and each `myCourses` item adds `group: 'in_progress' | 'completed'`.
  Words: "Continue: {title} · lesson {p} of {n}" / "Resume lesson"; "All lessons done — {title}" / "Review course";
  "Up next: {title}" with "Next lesson opens on {date}." or "Your next lesson isn’t open yet."; filters "All", "In
  progress", "Completed"; "Nothing in progress right now.", "No completed courses yet."
- **New** `GET /learn/courses/:slug/announcements` → `{ announcements: [{ id, title, body, createdAt }] }` (50 at
  most, newest first). 403 "Start this course to open its lessons."; 404 "This course isn’t available in the app."
  Empty: "No announcements yet. When your trainer posts one, you’ll see it here and get a notification."
- `GET /learn/courses/:slug` adds `discussion: { name: string } | null` (enrolled members only).
- **New** `POST /learn/courses/:slug/discussion` (no body) → `{ community: { slug: string } }`; then open
  `GET /communities/:slug`. 403 "The course discussion is for learners enrolled in this course." / "A community admin
  removed you from this course’s community, so it can’t add you back. Contact the trainer if you think this is a
  mistake."; 404 "This course doesn’t have a discussion community at the moment."; 500 "We could not open the
  discussion. Please try again." Button: "Ask the trainer / Discuss".

### F4. Hide a recommended course, About the trainer (25 Dec)

- **New** `POST /learn/recommended/:courseId/dismiss` (no body) → `{ courseId, dismissed: true }`, and its Undo,
  `DELETE /learn/recommended/:courseId/dismiss` → `{ courseId, dismissed: false }`. The website's X on a "Recommended
  for you" card: hidden for 180 days, on the website too; `recommended` in `GET /learn/courses` leaves it out from then
  on. 400 "Invalid suggestion." (not a course id); 500 "We could not hide this suggestion. Please try again." / "We
  could not undo that. Please try again." Words: X label "Dismiss {title}" ("Not interested"); after: "We won’t
  suggest {title} again." with "Undo".
- `GET /learn/courses/:slug` adds `aboutTrainer: { name: string; slug: string | null; bio: string | null; photoUrl:
  string | null; label: 'Verified trainer'; otherCourses: MobileCourseSummary[] } | null`: the website's "About the
  trainer" card, for courses by a trainer only (null for an organization's courses, or when it cannot be read).
  - `name` is the name on the trainer's approved application; `bio` their short bio (280 at most).
  - `slug` opens `GET /profiles/:slug` ("View trainer profile"); null when the member can't open that profile (no
    page, a block either way, a suspended account): show the name without a link.
  - `otherCourses`: "More courses by {name}", only the free recorded courses the app shows, of the website's three
    (so 0–3); hide the heading when empty. Never a paid course, a price or the website.
  - Heading "About the trainer". New build check: the course has the `aboutTrainer` key.

---

## Part G. Search and hashtags

### G1. Courses, Events and Hashtags results; Message and ⋯ on people

- `GET /search` accepts `type=courses|events|hashtags` and every answer adds `courses: MobileSearchResult[]`,
  `events: MobileSearchResult[]` and `hashtags: { tag: string; postCount: number }[]` (empty unless asked or under
  All). Courses open with `GET /learn/courses/:slug` (free recorded courses only, so a page can hold fewer than 20;
  if the course check fails, `courses: []` with `partial: true`); events with `GET /events/:id` (`slug` null).
  Under All: 3 courses, 3 events, 3 hashtags; one type: 20 a page (hashtags: 20, no further pages: `page=2` answers
  `hashtags: []`).
- People results add `relationship: { following: boolean; connection: { kind, connectionId } }` and
  `canMessage: boolean` (accepted connections). `connected` stays. People the website's search cards leave out
  (blocked either way, hidden profiles, suspended accounts) are left out, so a page can hold fewer than 20. If the
  cards cannot be read, the rows come without `relationship` and `canMessage`: check that they are present.
- Errors: 400 "Choose people, jobs, organisations, posts, communities, courses, events or hashtags."
- Words: hashtag count "1 post" / "{n} posts"; "No results for “{q}”. Try fewer letters, a rank like 2/O, or another
  tab."

### G2. Follow a hashtag

- **New** `GET /hashtags/:tag/follow` and `POST /hashtags/:tag/follow` `{ following: boolean }` → `{ tag,
  following, followers, posts }`. `tag` is the normalised tag (lower case, no "#"). `posts` is the tag's own count
  (the website's page may show a higher number once it has loaded posts). A valid tag nobody has used yet answers 200
  with `followers: 0` and `posts: 0`; following it creates the tag.
- 404 "This hashtag isn’t available." (only a tag that is not valid); 400 "Send { following: true } or { following:
  false }."; 403 `not_permitted` "Your account cannot follow hashtags right now."; 500 "We could not update this
  hashtag follow. Please try again." Labels "Follow" / "Following", "{n} follower(s)".

---

## Part H. Network, notifications, messages

### H1. Grouped suggestions, sorting, connected date, Message, pages you follow

- `GET /network?tab=discover` (no `section`, no `q`): `people` unchanged, plus `sections: { key, label, people:
  MobileNetworkPerson[] }[]` (12 each, a person only in their first section, empty sections dropped) and `more:
  MobileNetworkPerson[]` ("More people you may know"). `sections: []` and `more` = `people` while people suggestions
  are off. Labels: "Mutual connections", "Shipmates", "From your company", "From your institute", "Similar rank".
  Organisation profiles are left out of `people`, every section and `more` (C5).
- `GET /network?tab=discover&section={key}` → `people` is that section (40 at most; `[]` while people suggestions
  are off), plus `section` and `sectionLabel`; `totalCount` is that list's length.
- `GET /network?tab=connections&sort=recent|name` (recent, today's order, by default). Labels "Recently added" /
  "Name A–Z". The connected date is the existing `since` ("Connected on {Month D, YYYY}").
- A valid `section` or `sort` changes nothing on the other tabs, and `section` changes nothing with `q`.
- Errors: 400 "This list isn’t available." (an unknown section or sort, on any tab).
- Dismiss and Undo: `POST`/`DELETE /network/suggestions/:profileId/dismiss` (#843). Pages you follow:
  `GET /organizations` → `following` (E1).

### H2. The #843 screens

Routes exist. `GET /profiles/:slug/network` adds `detail` (the website's second line) to its locked answer, and says
"Only {first name} can see this list." when the member chose "Only me". `GET /profiles/:slug` → `network` adds
`note` (the website's line under the counts) and, on the member's own profile, `visibility` (their "Who can see my
connections" choice). Shipped with the network privacy note fix.

### H3. Delete a notification

- **New** `POST /notifications/delete` `{ ids: string[] }` (1–50; a grouped row sends all its ids) →
  `{ deleted: number; unreadCount: number }`. A repeated id counts once.
- 400 "Invalid notification." (not 1–50 ids, or an id that is not an id); 404 "This notification is no longer
  available. Refresh the page to see your latest notifications." (fewer deleted than sent: the others are gone; refresh the list); 500 "We could not delete this
  notification. Please try again." Menu label "Delete notification".

### H4. "Seen"

- `GET /messages/:id` adds to `conversation`: `otherReadUpTo: string | null` (message id) and `otherReadAt: string |
  null`, on the first page only (the answer without `before`/`after`; `conversation` is not on later pages); both
  null when the position cannot be read. Inbox conversations add `otherReadAt` next to the existing `otherReadUpTo`.
  The app's thread always has the position (the website's only for its 100 most recent conversations).
- The website's rule: each of your own messages shows "Seen" when `(createdAt, id) <= (otherReadAt, otherReadUpTo)`
  (time first, then id), else "Sent". Live updates: `conversation.read_cursor_advanced` `{ readerProfileId,
  lastReadMessageId, lastReadAt }`; keep the later position.

---

## Part I. Side menu and settings (no server change)

Settings rows and where each goes in the app:

| Website row | App |
|---|---|
| Profile information | screen (`GET`/`POST /profile`) |
| Plan & billing | left out (owner, after 1 Jan) |
| Earnings, Payout details | website link |
| Verifications | screen (`GET /settings/verifications`); applying opens the website |
| Creator access: Post a job, Create an event, Create a course | website links (I2) |
| Organizations | screen (E1) |
| Password, email & sessions; Two-step verification | website links |
| My Activities, Hidden posts | screen (D1) |
| Privacy | screen (`GET`/`POST /settings/privacy`) |
| Blocked & muted | screen (`GET /network/blocked`, `DELETE /network/muted/:id`) |
| Email notifications | screen (`GET`/`POST /settings/notifications`; push `/push/preferences`) |
| Newsletter | website link |
| Download my data | screen (`GET /account/export`) |
| Privacy policy | `GET /config` → `links.privacy` |
| Delete account | screen (`GET`/`POST /account/delete`) |
| Data saver (phones) | device setting |

---

## Plan vs code (where the live code decided)

1. **A1** No regions list exists; region is a typed box. The website's list shows closed jobs (labelled), so the
   app gets `closedReason` and `GET /jobs/:id?includeClosed=1`. The count is the page's count, not a total. The
   website also has `urgent` and `postedWithin`. `department` is one value (the website's parser reads the first);
   `joining` takes any 1–365, as the website's parser does.
2. **A2** "Not interested" appears only on ranked lists and only filters those.
3. **A3** The organization's slug was already sent. The recruiter row shows for every recruiter profile, as on the
   website.
4. **B1** The website removes a cover at once, without asking.
5. **B2/B3** The website's section rules moved out of its cookie-bound actions into
   `features/profiles/profile-section-updates.ts`; the website's actions and the app both call them (no change for
   the website). Sending `about` without `skills` must not wipe skills. A field left out keeps its saved value (the
   website's forms always send every field, filled in). The safety check answers 400, as the existing profile
   actions do. The organization search counts its own 60 a minute (in memory, per server).
6. **B5** Closing the completion reminder is device-only on the website. Similar people show only on desktop there.
   The professional record goes to other members only for Seafarer profiles (owner).
7. **C3** The repository records feedback for any post id; the route checks the post is visible first. The item
   is shown only in the ranked feed. The 403 words are new (the website never offers the item there).
8. **C4** `audience` was not sent before. The same leak was in three website places (repost photo description,
   "send to a connection" message, "Top for you" reason line); all fixed in the C4 PR.
9. **C5 / H1** Organization profiles came through app suggestions; the website drops them. They are now left out of
   `people`, every section and `more` on Discover without a search; a search still lists them, as the website's does.
10. **D1** Paging uses `next`, not `cursor`. Hidden and deleted lists have no paging. `/events/my` had no hosting
    list. The 403 words are new (the website redirects instead). The website's hidden thumbnail is a cookie-checked
    route, so the app gets a signed picture or none.
11. **E1** `GET /organizations/search` would hide an organization whose slug is `search`, so search is
    `GET /organizations?q=`.
12. **E2** Withdrawing needs the request id (one pending request per role). The request message is left out of the
    app (owner).
13. **E3** The tabs' words live in `app/(public)/organizations/[slug]/signed-in-page.tsx`; organization pages list
    paid courses, which the app leaves out, with its own empty words (owner).
14. **F1** Requirements, audience, length, learners and publisher name were already sent. The website accepts any
    category in its link, so the app does too.
15. **F2** `getOwnReview` is private; eligibility already includes the member's review. Reviews are keyed by slug.
    The website shows reviews from blocked members; the app hides their reviews (owner; the website follows in a separate PR).
16. **F3** Opening the discussion needs a write (`openDiscussion`), which the plan did not list. The website's
    "Archived" filter cannot be shown without prices, so it is left out.
17. **G1** The website's current search has Courses and Events but no Hashtags (only its older page has them); the
    app's hashtag results use the older page's rule. Search does not leave out paid courses; the app does, with a
    new read-only lookup (`marketplaceRepository.listPublishedCoursesByIds`).
18. **G2** The hashtag page shows the larger of the tag's count and the posts it loaded; the app has only the count.
19. **H1** The connected date was already sent (`since`). The website has no Undo for a dismissed person (the app
    does).
20. **H3** The website allows 50 ids and reports when some were already gone.
21. **H4** "Seen" shows under every one of your messages up to the other member's position, not only the last. The
    website reads the position only for its 100 most recent conversations; the app's thread always has it.
22. **I1** Plan & billing stays out (section 4).
23. **B3 (25 Dec)** The website's role rules moved nowhere: the app fills the role picker's fields from the saved
    values and the website's own section rules check them. The website's forms always send every role field, so a
    field left out keeps its saved value. A one-department profile type (Recruiter / HR, Trainer) is not given its
    department when nothing is saved, so the optional role can stay empty.
24. **B6 (25 Dec)** The website's "Add your organization" action read the cookie session; its rules, words and write
    moved to `features/organizations/unclaimed-organization-service.ts` (createUnclaimedOrganizationFor), which the
    website's action and the app both call (no change for the website). It is an action on `POST /profile`, not a new
    route, because it carries free text (the edge firewall's exact paths).
25. **B5 (25 Dec)** The label under the photo moved out of the website's header component into
    `features/profiles/profile-identity-label.ts`; the header and the app both call it.
26. **C6 (25 Dec)** The page count was already stored (`post_media.page_count`) and read with every post, so it is
    only passed on.
27. **F4 (25 Dec)** The website shows the trainer's card to everyone and links the name always; the app links it only
    when the profile opens for the member. The website's "More courses by" can list paid courses; the app keeps the
    free recorded ones.

## Known, out of scope

- **Search finds organization posts by the writer's name** (website and app). A post published as an organization
  is still found by searching the name of the person who wrote it (the search index stores the author's name). The
  owner will have it fixed separately, with a reindex migration, after 1 January; it is not part of this plan and
  needs nothing from the app.

All earlier open questions are answered and written into E2, E3, F2, B5 and the list above.
