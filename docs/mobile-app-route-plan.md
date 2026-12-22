# Mobile app: route plan for January 2027 onwards

Agreed by the owner on 21 Dec 2026; batches 1 and 2 swapped by the owner on 22 Dec (feed actions first). The app session builds its screens in the same order as the server routes
below, one batch at a time. Each batch is one set of server PRs and one staging deploy.

## Rules for every route

- Every route is a thin wrapper over the website's own feature code, as the existing `/api/mobile/v1` routes are.
  The same visibility, block, privacy and moderation rules apply, and the app never gets data the website would not
  show the same member.
- No migrations are needed for any batch: every feature below already has its tables. If one turns out to need a
  table after all, it takes the next free number, which is 0128 (0124 app push, 0125 test accounts, 0126
  join/approval/removal notifications and 0127 the Apple sign-in's bundle id are taken).
- Out of scope: admin, Learn Studio, hiring and organisation management. Those stay on the website.
- **Text and the edge firewall.** The firewall relaxes its script-in-body rule only for exact app paths:
  `messages`, `reports`, `posts`, `comments`, `account/delete`, and, in one firewall change (#825) applied after deploy 1,
  `profile` and `support` (batch 2) and `learn/answers` (batch 8).
  - Edits use those same paths with every id in the JSON body: post edits at `/posts`, comment edits at `/comments`,
    message edits at `/messages`. The firewall exempts only POST there, so an edit is a POST with an `action` field
    (`{ action: 'edit', postId, body }`); a body without `action` keeps its existing meaning (create or send).
  - Reposts with your thoughts go through `/posts` (`action: 'repost'`), and sending a post to a connection with a
    note through `/messages` (`action: 'send_post'`).
  - Actions with no text (save, hide, mute, react, delete) use per-id paths such as `/posts/:id/save`.
  - Community posts go through `/posts` with the community in the body.
- **Reports** already cover jobs, events, communities, profiles, posts, comments and messages through
  `POST /api/mobile/v1/reports`. Reporting a job needs only the app screen.
- **Realtime.** The app gets its live-connection pass from `POST /api/mobile/v1/realtime/ticket` and its typing pass
  from `POST /api/mobile/v1/realtime/typing-token`. It opens the WebSocket with `Origin: https://seanshore.net`.

## Owner decisions, 22 Dec

1. **Username after onboarding:** yes, as on the website: up to two changes, with the website's rules.
2. **Job alerts and recent searches:** no firewall change; free text behaves as it does on the website.
3. **Document links:** the app opens documents through short-lived signed links.
4. **DG profile document:** the app sends a plain file name such as `dg-profile.pdf`; those paths are not relaxed.
5. **Data export:** keeps the 10-minute recent sign-in.
6. **Live sessions:** include sessions for paid courses the member already bought.
7. **Firewall:** one change for batches 2 and 8 (#825 with #829's `learn/answers`), applied once with its own arm
   after deploy 1 has settled.
8. **Account security:** password, email, devices and two-step stay on the website; the app links to the website.
9. **Held for 1 Jan:** #684 (USD prices) and the Creator Pro wording on the verifications screen (#840).

## Order

### First January deploy (2–3 Jan): server work already written

- #802: the live-connection and typing passes above.
- #785: profile sections, Maritime Match and job filters.
- #798: app push devices and preferences, with migration 0124. Push stays switched off until its own later steps.
- Sign in with Apple: `POST /api/mobile/v1/auth/apple` switched on (infra apply, migration 0127 and the owner's
  Apple key), for the store app and the staff test build (`net.seanshore.app.preview`). The app
  shows the button when `GET /api/mobile/v1/config` reports it, and needs the Sign in with Apple entitlement in its
  iPhone build.

The website fixes in the same deploy (#760–#764, #768, #770, #800) need no app screen.

### Batch 1: feed actions

The app already has these screens, hidden behind flags until each route is live. Six draft PRs, written during the
freeze and merged from 3 Jan:

- **Feed mode:** `mode` ('top' | 'recent') on every `GET /feed` page, and `POST /feed/mode` saving the member's choice
  in the website's own store (every device follows it).
- **Post menu** (the website's post menu): save and unsave, hide and unhide, mute (the organisation for an
  organisation post, else the author), edit and delete own posts, restore a deleted post, and the saved posts list
  (`GET /posts/saved`). Each post tells the app whether the member may edit or delete it and whether they follow its
  author. Unfollow (`POST /network/actions`) and Report (`POST /reports`) already exist.
- **Repost and send:** repost, repost with your thoughts, send to a connection (as a message), and the website's
  connection search for choosing who to send to.
- **Who reacted:** the website's reactor list for a post or a comment, paged, with each person's name, headline,
  photo, current organisation and reaction. Authors on posts and comments, and `/me`, carry the current
  organisation the website shows under the name.
- **Comments:** like and unlike, the like count and the member's own reaction, edit (the website's 15-minute
  window) and delete own comments. Comments stay oldest first: the website has no "Most relevant" order.
- **Polls and new posts:** poll voting, and the "new posts since" count the website polls for (realtime also
  carries `feed.post_created` and `feed.post_reaction_changed`).
- Left out (owner, 22 Dec), on the website and in the app: a verified tick on people, the connection degree
  (1st/2nd/3rd) and a repost count. The website shows "Verified" only on organisations. A repost count may come back
  later as a website change first.

### Batch 2: onboarding and profile basics

Members who sign up in the app can't finish onboarding there today: most routes answer `onboarding_required`.

- onboarding
- username
- privacy choices and preferences
- edge firewall: `profile` and `support` join the relaxed paths (one Terraform change, applied with an arm)

### Batch 3: small everyday items

- Messages: edit, delete and react to a message
- Notifications: filters (Jobs, My posts, Mentions, Learning), applied on the server with the website's own rules
- Network: blocked list and unblock
- Profiles: connection state and counts

### Batch 4: Communities and Events

- Communities: browse, join or request, leave, read and post
- Events: browse, attend, withdraw, my events

### Batch 5: Jobs, search and organisations

- Jobs: save and saved list, alerts, my applications, withdraw, report (through `/reports`)
- Search: posts and communities tabs; recent searches (the website keeps them for 90 days)
- Organisations: follow

### Batch 6: rich posts and uploads

These share one upload-and-scan path, so they go together.

- video and document posts
- @mentions while writing
- photo tagging
- maritime document (DG profile) upload

### Batch 7: account

- Security, behind the existing recent-sign-in check: change password or email, signed-in devices, backup codes,
  2-step on/off
- email notification settings
- download my data
- verifications, support requests, guides

### Batch 8: Learn

- quizzes, assignments, certificates, live sessions, company invitations
