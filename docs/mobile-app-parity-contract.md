# Mobile app: parity contract (website → app), items A1–H4

Written 24 Dec 2026 from the owner's finish plan ("Sea N Shore app: finish the app to match the website", server
part) and the live code on `feat/aws-native-phase-0-1` after batches 4–8. The mobile session builds from this
document; the server PRs implement it one part at a time (A–H; I needs no server work). Where this document and the
plan differ, the live code decided and the difference is listed under **Plan vs code** at the end.

## Conventions (unchanged from `/api/mobile/v1`)

- Every path below is under `/api/mobile/v1`. Every route takes `Authorization: Bearer <access token>` only; no
  cookie session is read. A missing or revoked sign-in is the only 401.
- Success is the route's own JSON object. Failure is `{ error: { code, message } }` (field errors add `fields`), with
  the stable codes of `features/mobile-api/http.ts`: `invalid_request` (400), `not_found` (404), `not_permitted`
  (403), `onboarding_required` (403), `content_blocked` (403), `conflict` (409), `rate_limited` (429),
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

---

## Part A. Jobs like the website

### A1. Five tabs, location, all filters and sorting

`GET /jobs` gains the website's own query names (`features/jobs/search.ts`, `parseJobSearchParams`):

| Name | Values | Notes |
|---|---|---|
| `mode` | `for-you` \| `sea` \| `shore` \| `urgent` \| `recent` | anything else reads as `for-you`; `urgent` shows urgent jobs only; `recent` is the last 7 days |
| `sort` | `recommended` \| `best` \| `recent` \| `joining` \| `salary` | anything else reads as `recommended`; under `mode=recent`, recommended/best read as recent |
| `department` | a department key from `GET /jobs/filters` | repeatable, 20 at most |
| `region` | free text, 120 characters at most | the website's box: matches a job's sailing region exactly, or Worldwide |
| `joining` | `7` \| `14` \| `30` \| `60` | joining within that many days |
| `certificate` | a name from `GET /jobs/filters` | repeatable |
| `experience` | 0–70 | years |
| `salaryMin`, `salaryMax` | ≥ 0 | |
| `verified`, `easyApply`, `urgent` | `1` | |
| `postedWithin` | 1–365 | days (the website has it; the plan did not name it) |

Already accepted: `q`, `rank` (repeatable or comma-separated), `vesselType`, `cursor`.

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
  nextCursor: string | null      // send back as ?cursor=, as today
}
type MobileJobListItem = MobileJobSummary & {
  viewer: { saved: boolean; applied: boolean }
  easyApply: boolean
  /** The website lists closed jobs labelled; null while open. */
  closedReason: 'apply_by_passed' | 'joining_passed' | null
}
```

- A closed job opens with `GET /jobs/:id?includeClosed=1` (without it, closed jobs still answer 404 as today).
- Errors: 400 `invalid_request` "Shorten your search and try again." (q over 120), "Clear the filters and try
  again." (a filter value too long), "This page of jobs has expired. Pull to refresh." (bad `cursor`), "The filters
  changed. Pull to refresh." (a cursor from other filters).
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
  - Errors: 400 "Invalid suggestion."; 500 "We could not hide this suggestion. Please try again." /
    "We could not undo that. Please try again."
  - Words after dismissing: "We won’t show {title} in Jobs for you." with Undo. Offer it only when the list says
    `canDismiss: true`.

### A3. Similar jobs, company link, Message recruiter

- `GET /jobs/:id` adds `similarJobs: MobileJobSummary[]` (4 at most, live jobs, `match: null`; `[]` when they
  cannot be read). Heading: "Similar jobs". The organization's slug is already in `organization.slug`.
- `GET /jobs/applications`: each application adds `recruiter: { profileId: string; canMessage: boolean } | null`.
  `canMessage` is true only for an accepted connection. Menu row "Message recruiter"; when `canMessage` is false the
  row shows "Connect first" and "You can message accepted connections only." Messaging uses the existing
  `POST /messages/conversations { targetProfileId }`.

---

## Part B. Edit your whole profile

All edits are `POST /profile` with an `action` (the firewall's relaxed path). Errors for every action: 400
`invalid_request` with `fields` (the website's field words), 403 `content_blocked` (the safety check's words),
500 `server_error` "We could not save this section. Please try again." unless stated.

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
  The username is not part of it (it stays `action: 'username'`).
- **New** `GET /profile/organization-search?q=` (2–80 characters) → `{ query, organizations: [{ id, slug, name,
  logoUrl, verified, type, location }] }` (8 at most). 60 searches a minute: 429 `rate_limited` "You searched a lot
  in the last minute. Wait a moment and try again, or keep typing the name and save it as text."
- `GET /profile` adds `fullName`, `location`, `currentCompany`, `currentOrganization` (`{ id, slug, name } | null`),
  `rank`, `contactVisibility`, `persona`, `roleDepartmentKey`, `roleKey`, `roleOtherText`.
- Limits and words: name 2–120 "Add your full name."; headline 4–160 "Add a professional headline."; location 120;
  organization 160; rank 100; contact visibility labels "Private" / "Members only" / "Public"; "We could not check
  the organization you chose. Please try again."

### B3. Skills, professional record, profile type and goals

- `{ action: 'about', summary, skills?: string[] }`: 20 skills at most, 1–80 characters each. **Without `skills`
  the member's skills are kept** (old builds send only `summary`).
- `{ action: 'professional', rank, currentVessel?, sailingExperienceYears?, vesselTypes?, tradingAreas?,
  availableFrom?, openToShoreCareer? }`: Seafarer profiles only, else 403 `not_permitted` "Maritime experience is
  available only for Seafarer profiles." Words: "Add your current or most recent rank.", "Enter a valid date.",
  "Pick a date within the next three years."
- `{ action: 'goals', persona, profileIntents: string[], currentCompany?, currentCompanyId?, specialization?,
  institutionName?, communityRelationship? }`: "Choose the option that best describes you.", "Choose at least one
  thing you want to do on Sea N Shore.", failure "We could not save your profile type and goals. Please try again."
- `GET /profile` adds `skills`, `currentVessel`, `sailingExperienceYears`, `vesselTypes`, `tradingAreas`,
  `availableFrom`, `openToShoreCareer`, `profileIntents`, `specialization`, `institutionName`,
  `communityRelationship`, and `detailFields: string[]` (the persona's extra fields, as the website shows them) and
  `canEditProfessional: boolean`. Maritime Match reads the profile when asked, so a saved change shows at once.

### B4. Experience and certificate forms

- **New** `GET /taxonomy?kind=vessel|certificate|rank` → `{ kind, options: string[] }` (the website's suggestion
  lists; typed text is still accepted). Other kinds: 400 "Choose vessel, certificate or rank."
- Experience and certificate entries already round-trip every field through `GET`/`POST /profile`.

### B5. Profile completion, Download CV, fuller profile page

- `GET /me` adds `completion: { percent: number; hint: string | null } | null` (null until onboarding is done).
  Banner: "Complete your profile · {percent}%" with the hint; hidden at 100%. Closing it is kept on the phone.
- **New** `GET /profile/cv` → the PDF (`application/pdf`, `Content-Disposition: attachment;
  filename="{username}-maritime-cv.pdf"`, `Cache-Control: no-store`). 403 `onboarding_required` "Finish your
  profile on the website first."
- `GET /profiles/:slug` adds `profile.availableFrom`, `profile.openToShoreCareer`,
  `organizations: [{ slug, name, logoUrl, verified, roleLabel, relation: 'manages' | 'works_at' }]` (headings "Owns
  or manages" / "Works at") and `similarPeople: MobileNetworkPerson[]` (5 at most, someone else's profile only,
  `[]` while people suggestions are off; heading "People similar to {first name}").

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
  - 400 "Invalid post."; 404 "This post isn’t available." (not visible to the member); 403 `not_permitted` on the
    member's own post or one they may delete; 503 "We could not save that. Please try again."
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

No new route: `GET /network?tab=discover` gives the people. The server now leaves organization profiles out of
suggestions, as every website suggestion row does. The website places the row after every 8th post (after posts 8,
16, 24…), 10 people visible, Home only. Words: "People you may know", "See all", "Dismiss {name} suggestion",
"You’ve seen everyone we can suggest for now" / "New members join every week. Invite colleagues you have sailed or
worked with, or search for someone you know.", "Connection request sent to {name}.", "{name} removed from your
suggestions."

---

## Part D. My Activities

### D1. Posts, Comments, Jobs applied, Events, Learning, Hidden, Recently deleted

- **New** `GET /activities?tab=posts|comments|hidden|deleted[&next=]`:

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
- On hidden organization posts `author` carries the organization (C4).
- Jobs applied: `GET /jobs/applications`. Learning: `GET /learn/courses` → `myCourses` (free courses only).
- Events: `GET /events/my` adds `hosting: MobileEvent[]` (the website's first 6; drafts and cancelled events
  included, as the website lists them). "Manage hosted events" opens the website.
- Errors: 400 "Choose posts, comments, hidden or deleted."; 400 "The next page request was invalid." (bad `next`);
  403 `onboarding_required`.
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
- **New** `GET /organizations?q=` (search; trimmed, 100 characters) → `{ query, results: [{ slug, name, type,
  verified, unclaimed, requestState: 'none' | 'pending' | 'member' }] }` (20 at most; `[]` under 2 characters:
  "Enter at least 2 characters to search.").
- Words: "You are not part of an organization yet. Find the one you work with below and request access, or register it
  if it is not on Sea N Shore."; "You are not following any organizations yet. Open an organization and choose Follow
  to see its updates."; "You already follow every verified organization we can suggest. Use search to find more.";
  "No organization matches “{q}”. Check the spelling or try a shorter name. If it is not on Sea N Shore yet,
  register it below."

### E2. Request to join, and withdraw a request

- `GET /organizations/:slug` adds `viewer: { roleLabel: string | null; pendingRequest: { id: string;
  requestedRole: string } | null }`. Header: "Request to join", "See your request" (pending), "Claim this page"
  (unclaimed; opens the website).
- **New** `POST /organizations/:slug/access-request` `{ role }` (strict; roles `member`, `recruiter`,
  `administrator`, `lms_manager`, `event_manager`, `content_manager`, `analyst`; `member` when missing) →
  201 `{ request: MobileAccessRequest }`. **No message:** the website's message is optional and this path carries no
  free text.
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
  - 404 "This request could not be found. It may have been withdrawn. Reload the page to see the latest requests."
  - 409 "Only requests that are still waiting can be withdrawn. Reload the page to see the latest status."
  - 500 "We could not save this change. Check your connection and try again."
- Asking Sea N Shore to step in on a request stays on the website (it needs a typed reason).

### E3. Events, Courses and People tabs

- **New** `GET /organizations/:slug/events` → `{ events: MobileEvent[] }` (upcoming, 30 at most). Empty: "{name}
  has no upcoming events."
- **New** `GET /organizations/:slug/courses` → `{ courses: MobileCourseSummary[], hiddenPaidCourses: boolean }`
  (free recorded courses only, as everywhere in the app). Empty: "{name} has not published any courses yet." when
  `hiddenPaidCourses` is false; otherwise the app says the courses open on the website (no price, no buy link).
- **New** `GET /organizations/:slug/people` → `{ total: number; people: { slug: string; fullName: string;
  headline: string | null; avatarUrl: string | null; roleLabel: string | null }[] }` (60 at most; blocked members
  either way and inactive accounts left out). Intro: "The team on Sea N Shore and members who list {name} as their
  current organization."; empty "Nobody lists {name} as their organization yet."; missing headline "Maritime
  professional".
- Errors for all three: 404 "This organisation isn’t available."; 500 "{Events|Courses|People} could not be loaded
  right now. Reload the page to try again."

---

## Part F. Learn

### F1. Categories, recommended, fuller course page

- `GET /learn/courses` takes `category` (one of the website's list; 80 characters at most) and adds
  `categories: string[]` (Deck, Engine, Tankers, LNG/LPG, Offshore, SIRE 2.0, Safety, Maritime Law, Leadership,
  Human Factors, Shore Careers, Mental Health, Exams & Assessments) and
  `recommended: (MobileCourseSummary & { reason: string })[] | null` (only without `q` and `category`; null while
  course suggestions are off). With `category`, `myCourses` is `[]` (as with `q`). Words: "Recommended for you" /
  "From your certificates, rank and what members in your rank are taking."; "No published courses match these
  filters yet."
- `GET /learn/courses/:slug` adds `trailer: { url: string; hlsUrl: string | null; expiresAt: string } | null`,
  `publisher: { kind: 'organization' | 'trainer'; slug: string; name: string; label: string } | null` ("Verified
  organization" / "Verified trainer"), `alsoTook: MobileCourseSummary[] | null` ("Learners also took", free
  recorded courses only) and `rating: { average: number; count: number } | null`. Requirements, who it is for, total
  length and learners are already sent. Play the trailer only on tap when the phone's "Use less data" is on.

### F2. Ratings and reviews

- **New** `GET /learn/courses/:slug/reviews` → `{ averageRating: number | null; reviewCount: number; reviews: { id,
  rating, body, reviewedAt, reviewer: { slug, name } | null, reply: { body, repliedAt } | null }[]; eligibility: {
  canReview: boolean; reason: 'not_enrolled' | 'access_ended' | 'course_team' | 'progress' | null;
  progressPercent: number; review: { rating, body, status: 'pending' | 'approved' | 'rejected' | 'removed',
  updatedAt } | null } }` (20 reviews at most).
- Write: `POST /learn/answers` `{ action: 'review', slug, rating: 1–5, body?: string (2,000 at most) }` →
  `{ review }`.
  - 400 "Choose from 1 to 5 stars." / "Your review can be at most 2,000 characters."
  - 403 `not_permitted`: "Only learners enrolled in this course can rate it." / "People who run this course can’t
    rate it." / "Your access to this course has ended, so you can’t rate it now." / "You can rate this course once
    you’ve completed at least 20% of it."
  - 403 `content_blocked`; 404 "This course isn’t available in the app."; 500 "We could not save your rating.
    Please try again."
- Words: hide the form for `course_team` and `not_enrolled`; "You can rate this course once you’ve completed 20% of
  it. You’re at {n}%."; "Waiting for approval. Sea N Shore checks every review before it appears on the course page.
  This usually takes a day or two."; "Published" / "Not published" / "Removed". No reviews section at 0 reviews.

### F3. Resume, filters, announcements, discussion

- `GET /learn/courses` adds `resume: { slug, title, kind: 'next' | 'all_done' | 'waiting', lesson: { id, title } |
  null, position: number | null, total: number | null, opensAt: string | null } | null` (the website's resume card;
  null when that course is not in the app), and each `myCourses` item adds `group: 'in_progress' | 'completed'`.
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

---

## Part G. Search and hashtags

### G1. Courses, Events and Hashtags results; Message and ⋯ on people

- `GET /search` accepts `type=courses|events|hashtags` and every answer adds `courses: MobileSearchResult[]`,
  `events: MobileSearchResult[]` and `hashtags: { tag: string; postCount: number }[]` (empty unless asked or under
  All). Courses open with `GET /learn/courses/:slug` (free recorded courses only); events with `GET /events/:id`.
  Under All: 3 courses, 3 events, 3 hashtags; one type: 20 a page (hashtags: 20, no further pages).
- People results add `relationship: { following: boolean; connection: { kind, connectionId } }` and
  `canMessage: boolean` (accepted connections). `connected` stays.
- Errors: 400 "Choose people, jobs, organisations, posts, communities, courses, events or hashtags."
- Words: hashtag count "1 post" / "{n} posts"; "No results for “{q}”. Try fewer letters, a rank like 2/O, or another
  tab."

### G2. Follow a hashtag

- **New** `GET /hashtags/:tag/follow` and `POST /hashtags/:tag/follow` `{ following: boolean }` → `{ tag,
  following, followers, posts }`.
- 404 "This hashtag isn’t available."; 400 "Send { following: true } or { following: false }."; 403
  `not_permitted` "Your account cannot follow hashtags right now."; 500 "We could not update this hashtag follow.
  Please try again." Labels "Follow" / "Following", "{n} follower(s)".

---

## Part H. Network, notifications, messages

### H1. Grouped suggestions, sorting, connected date, Message, pages you follow

- `GET /network?tab=discover` (no `section`, no `q`): `people` unchanged, plus `sections: { key, label, people:
  MobileNetworkPerson[] }[]` (12 each, a person only in their first section, empty sections dropped) and `more:
  MobileNetworkPerson[]` ("More people you may know"). `sections: []` and `more` = `people` while people suggestions
  are off. Labels: "Mutual connections", "Shipmates", "From your company", "From your institute", "Similar rank".
- `GET /network?tab=discover&section={key}` → `people` is that section (40 at most), plus `section` and
  `sectionLabel`.
- `GET /network?tab=connections&sort=recent|name` (recent, today's order, by default). Labels "Recently added" /
  "Name A–Z". The connected date is the existing `since` ("Connected on {Month D, YYYY}").
- Errors: 400 "This list isn’t available." (unknown section or sort).
- Dismiss and Undo: `POST`/`DELETE /network/suggestions/:profileId/dismiss` (#843). Pages you follow:
  `GET /organizations` → `following` (E1).

### H2. The #843 screens

Routes exist. `GET /profiles/:slug/network` adds `detail` (the website's second line) to its locked answer, and says
"Only {first name} can see this list." when the member chose "Only me". `GET /profiles/:slug` → `network` adds
`note` (the website's line under the counts) and, on the member's own profile, `visibility` (their "Who can see my
connections" choice). Shipped with the network privacy note fix.

### H3. Delete a notification

- **New** `POST /notifications/delete` `{ ids: string[] }` (1–50; a grouped row sends all its ids) →
  `{ deleted: number; unreadCount: number }`.
- 400 "Invalid notification."; 404 "This notification is no longer available. Refresh the page to see your latest
  notifications." (fewer deleted than sent: the others are gone; refresh the list); 500 "We could not delete this
  notification. Please try again." Menu label "Delete notification".

### H4. "Seen"

- `GET /messages/:id` adds to `conversation`: `otherReadUpTo: string | null` (message id) and `otherReadAt: string |
  null`. Inbox conversations add `otherReadAt` next to the existing `otherReadUpTo`.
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
   website also has `urgent` and `postedWithin`.
2. **A2** "Not interested" appears only on ranked lists and only filters those.
3. **A3** The organization's slug was already sent.
4. **B1** The website removes a cover at once, without asking.
5. **B2/B3** The rules sit in cookie-bound actions; member-taking versions are added beside them (no change for the
   website). Sending `about` without `skills` must not wipe skills.
6. **B5** Closing the completion reminder is device-only on the website. Similar people show only on desktop there.
7. **C3** The repository records feedback for any post id; the route checks the post is visible first. The item
   is shown only in the ranked feed.
8. **C4** `audience` was not sent before. The same leak was in three website places (repost photo description,
   "send to a connection" message, "Top for you" reason line); all fixed in the C4 PR.
9. **C5** Organization profiles came through app suggestions; the website drops them.
10. **D1** Paging uses `next`, not `cursor`. Hidden and deleted lists have no paging. `/events/my` had no hosting
    list.
11. **E1** `GET /organizations/search` would hide an organization whose slug is `search`, so search is
    `GET /organizations?q=`.
12. **E2** Withdrawing needs the request id (one pending request per role). The request message is left out (see
    open questions).
13. **E3** The tabs' words live in `app/(public)/organizations/[slug]/signed-in-page.tsx`; organization pages list
    paid courses, which the app leaves out.
14. **F1** Requirements, audience, length, learners and publisher name were already sent.
15. **F2** `getOwnReview` is private; eligibility already includes the member's review. Reviews are keyed by slug.
16. **F3** Opening the discussion needs a write (`openDiscussion`), which the plan did not list. The website's
    "Archived" filter cannot be shown without prices, so it is left out.
17. **G1** The website's current search has Courses and Events but no Hashtags (only its older page has them); the
    app's hashtag results use the older page's rule. Search does not leave out paid courses; the app does.
18. **H1** The connected date was already sent (`since`). The website has no Undo for a dismissed person (the app
    does).
19. **H3** The website allows 50 ids and reports when some were already gone.
20. **H4** "Seen" shows under every one of your messages up to the other member's position, not only the last.
21. **I1** Plan & billing stays out (section 4).

## Open questions for the owner

1. **E2 message.** Leave the optional "Message to the organization's admins" out of the app (default), or carry it
   through `POST /profile { action: 'organization_access_request' }`?
2. **E3 paid-only organizations.** Words for an organization whose courses are all paid, e.g. "Courses from {name}
   open on the website."
3. **F2 blocked reviewers.** The website shows reviews from people the member has blocked; the app follows the
   website unless told otherwise.
4. **Search side channel (website and app).** A post published as an organization is still found by searching the
   name of the person who wrote it (the search index stores the author's name). Fixing it needs a reindex migration.
5. **Pre-existing:** the app's profile sends the professional record (rank, vessel…) for every profile type; the
   website shows that card only on Seafarer profiles.
