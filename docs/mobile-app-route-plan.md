# Mobile app: route plan for January 2027 onwards

Agreed by the owner on 21 Dec 2026. The app session builds its screens in the same order as the server routes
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
  `messages`, `reports`, `posts`, `comments`, `account/delete`, and from batch 1 `profile` and `support`.
  - Edits use those same paths with every id in the JSON body: post edits at `/posts`, comment edits at `/comments`,
    message edits at `/messages`.
  - Community posts go through `/posts` with the community in the body.
- **Reports** already cover jobs, events, communities, profiles, posts, comments and messages through
  `POST /api/mobile/v1/reports`. Reporting a job needs only the app screen.
- **Realtime.** The app gets its live-connection pass from `POST /api/mobile/v1/realtime/ticket` and its typing pass
  from `POST /api/mobile/v1/realtime/typing-token`. It opens the WebSocket with `Origin: https://seanshore.net`.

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

### Batch 1: onboarding and profile basics

Members who sign up in the app can't finish onboarding there today: most routes answer `onboarding_required`.

- onboarding
- username
- privacy choices and preferences
- edge firewall: `profile` and `support` join the relaxed paths (one Terraform change, applied with an arm)

### Batch 2: feed actions

- Top for you / Recent switch (the feed already serves both; this saves the member's choice)
- see who reacted
- edit, delete and react to comments
- poll voting
- edit, delete and restore posts
- save, hide and unhide, and the saved posts list
- repost and send to a connection
- live new posts and counts: realtime already carries `feed.post_created` and `feed.post_reaction_changed`; the
  app adds a "new posts since" count route, as the website polls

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
