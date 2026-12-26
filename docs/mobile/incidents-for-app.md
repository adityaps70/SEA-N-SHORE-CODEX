# Incident Investigation for the app (API v1)

Owner decision, 26 Dec: Incident Investigation is its own section of Learn, not a course category. On the website it
lives at `/learn/incidents` and `/learn/incidents/<slug>` (the addresses stay, because links are already shared). Underneath, an incident is still a course in the
`Incident Investigation` category. It has a video lesson with captions, an article lesson ("What happened and what to
learn") and a quiz. Nothing stored changed, and no migration was needed.

## Round 2 (owner, 26 Dec): members only, and the new title

- **Members only.** The video, captions, "What to learn", the full article and the quiz need a signed-in member. The
  app's incident routes already need a Bearer token, so every signed-in app user still gets everything, with no extra
  step and no enrolment to watch. On the website a signed-out visitor now sees only the cover, title, incident type,
  short intro, key facts, Share and a "Sign up free to watch the full video" box.
- **Captions.** `/api/learn/captions/<lessonId>` no longer opens incident captions to everyone: signed out it answers
  404. The video player cannot send the Bearer token with a captions track, so `captionsUrl` from
  `GET /learn/incidents/:slug` is now a **signed address that works for two hours** (never shorter than the video address) without a session or header:
  `https://seanshore.net/api/learn/captions/<lessonId>?exp=<unix seconds>&sig=<signature>`. Use it exactly as given.
  An expired or altered address answers 404: fetch the incident again for a fresh one (as for the video URL).
- **Title.** The section is called "Incident Investigation" everywhere (headings, tabs, list titles, back links,
  labels). It was "Incidents".

### What the app session must change

1. Rename the section and screens from "Incidents" to **"Incident Investigation"**: the Learn section heading, its
   tab or chip, the list screen title (for example "See all" opens "Incident Investigation"), the back link
   ("Back to Incident Investigation") and any search or My learning label that says "Incident" or "Incidents".
2. **Captions:** load `captionsUrl` as returned, with its query string, and never build the captions address from
   `lessonId` yourself (that unsigned address now answers 404 without a website session). If the player is kept
   open for more than two hours and reloads the track, fetch the incident again for a fresh `captionsUrl` (the same as
   when `expiresAt` passes for the video).
3. Nothing else changes in the routes or fields. `captionsUrl` keeps its name and type (`string | null`).

## What changed in the existing app routes

These changes only add or remove list entries. No field was removed or renamed.

- `GET /api/mobile/v1/learn/courses` no longer returns incidents in `courses`, `myCourses`, `recommended` or `resume`.
  `categories` no longer lists `Incident Investigation`.
- `GET /api/mobile/v1/search` no longer returns incidents among course results.
- A course's "About the trainer" (`otherCourses`) and "Learners also took" no longer list incidents.
- The detail, lesson, enrol, quiz and answer routes still work for an incident slug. The app uses them for the quiz
  (see below).

## Routes

Both routes need a Bearer token, like every `/api/mobile/v1` route. They use no cookie session.

### `GET /api/mobile/v1/learn/incidents`

Returns every published incident, newest first by published date.

```json
{
  "incidents": [
    {
      "slug": "yangze-7-miss-peggy-collision",
      "title": "…",
      "intro": "the short intro (the description)",
      "coverUrl": "https://… (short-lived) | null",
      "minutes": 10,
      "incidentType": "Collision",
      "place": "Houston, USA",
      "month": "July 2024",
      "placeAndMonth": "Houston, Jul 2024",
      "publishedAt": "2026-12-20T08:00:00.000Z"
    }
  ]
}
```

Some fields can be `null`:

- `minutes`, when the video length is not known.
- `incidentType`, `place`, `month` and `placeAndMonth`, until the key-fact lines are added in Learning Studio.

Leave out a line that is `null`.

### `GET /api/mobile/v1/learn/incidents/:slug`

Returns one published incident. A real course, an unpublished incident or an unknown slug returns
`404 { error: { code: 'not_found' } }`.

```json
{
  "incident": {
    "slug": "…", "title": "…", "intro": "…", "coverUrl": "… | null", "minutes": 10, "publishedAt": "…",
    "video": {
      "lessonId": "uuid", "title": "…", "kind": "upload | youtube | vimeo",
      "url": "signed MP4, or the YouTube/Vimeo page", "hlsUrl": "… | null", "expiresAt": "… | null",
      "resumeAt": 0, "watermark": null,
      "captionsUrl": "https://seanshore.net/api/learn/captions/<lessonId>?exp=…&sig=… (two hours) | null",
      "durationSeconds": 600
    },
    "article": {
      "lessonId": "uuid", "title": "…", "format": "plain | html",
      "body": "the WHOLE article (sanitized HTML, or plain text)",
      "blocks": [ "the same native blocks as a course article lesson, with signed images" ]
    },
    "keyFacts": {
      "incidentType": "…", "date": "19 July 2024", "dateIso": "2024-07-19", "place": "…",
      "shipType": "…", "result": "…", "source": "NTSB MIR-26-24", "sourceUrl": "https://…"
    },
    "whatToLearn": ["…"],
    "shareUrl": "https://seanshore.net/learn/incidents/<slug>",
    "quiz": { "lessonId": "uuid", "title": "…", "signedIn": true, "result": { "score": 4, "total": 5, "passed": true, "awaitingGrading": false } }
  }
}
```

- `video`, `article` and `quiz` are `null` when the incident has no such lesson.
- `quiz.result` is present only once the member has an attempt. It shows the latest attempt, in marks when the quiz
  uses marks.
- Every key in `keyFacts` is optional. Show only the keys that are present, and show no facts box when the object is
  empty.
- `article.body` and `article.blocks` hold the full article, including the NTSB timeline and the correction to the
  Yangze 7 video. Render all of it, after the video.
- `captionsUrl` is a signed address that works for two hours without a session or header. Load it as WebVTT, with
  its query string. After that it answers 404: fetch the incident again and try the new address once.
- `expiresAt` works as it does for course lessons. Fetch the incident again to get a fresh video URL.

## What the app session must add for its own Incident Investigation section

1. **A Learn section above the courses, headed "Incident Investigation".** Call `GET /learn/incidents` and show the newest four as small cards, then
   "See all". Hide the section when the list is empty.
   - Each card shows only:
     - the cover at 16:9, with a play icon and `"<minutes> min"`;
     - `incidentType`;
     - the title, two lines at most;
     - `placeAndMonth`.
   - Do not show a level, price, publisher, "You'll learn" or a View button. The whole card opens the incident.
2. **An "Incident Investigation" list screen** ("See all"), showing every incident with the same card.
3. **An incident screen** (`GET /learn/incidents/:slug`), in this order:
   1. title, then intro;
   2. the video with captions (the signed `captionsUrl`);
   3. key facts (Date, Place, Ship type, Result), each only when present;
   4. "What to learn" (`whatToLearn`);
   5. the full article under "What happened and what to learn" (`article.blocks`);
   6. the quiz;
   7. Share (`shareUrl`), and the source (`keyFacts.source`, linking to `keyFacts.sourceUrl`).
4. **The quiz.** It reuses the existing course routes, with no separate step on screen:
   1. If `quiz.result` is present, show "Your result: 4/5, passed".
   2. On "Take the quiz", call `POST /learn/courses/:slug/enroll`. For an incident this is silent: no notice and no
      email. A member who already has an enrolment keeps their progress and results.
   3. Call `GET /learn/courses/:slug/lessons/:quizLessonId/quiz` to get the quiz.
   4. Submit with `POST /learn/answers` and `{ action: 'quiz_submit', … }`, as for a course quiz.
   5. Afterwards, fetch the incident again to refresh `quiz.result`.
   6. The quiz route answers 404 when the quiz is still locked. This happens if the quiz needs the video to be
      watched first. In that case, record progress on the video with `POST /learn/progress`, as for a course lesson.
5. **Wording.** On incident screens never use the words course, enrol/enroll/enrolment, trainer, level or
   certificate. Incidents issue no certificates.
6. **Links.** A link to `/learn/courses/<incident-slug>` (or `/learn`, `/preview/…`) now returns a permanent redirect
   (308) to `/learn/incidents/<slug>`. Map those addresses to the incident screen.

## Follow-up (later, not part of this change)

- The app gets no captions address for normal course videos: the course lesson routes send no `captionsUrl`, so a
  course video's separate caption file never shows in the app. A later change should add a signed, short-lived
  `captionsUrl` to the course lesson routes in the same way (app session, 26 Dec).
