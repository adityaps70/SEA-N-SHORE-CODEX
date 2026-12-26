import { MainLandmark } from '@/components/layout/main-landmark'
import type { Metadata } from 'next'
import { cache } from 'react'
import Image from 'next/image'
import Link from '@/components/navigation/intent-link'
import { notFound } from 'next/navigation'
import { ArrowLeft, CheckCircle2, ExternalLink, LogIn, Play, UserPlus } from 'lucide-react'
import { jsonLdScript } from '@/components/marketing/faq/faq-data'
import { getVerifiedUser } from '@/features/auth/queries'
import { renderArticleHtml } from '@/features/learning/article-html'
import { incidentPath, INCIDENTS_PATH } from '@/features/learning/course-categories'
import { IncidentQuizStart } from '@/features/learning/components/incident-quiz-start'
import { IncidentShareButton } from '@/features/learning/components/incident-share-button'
import { MaterialBody, MaterialPlayer } from '@/features/learning/components/material-player'
import { IncidentQuizWording, QuizLessonActivity } from '@/features/learning/components/quiz-lesson-activity'
import { hasIncidentFacts, type IncidentFacts } from '@/features/learning/incident-facts'
import { incidentQuizResult, incidentQuizResultLabel } from '@/features/learning/incident-quiz-result'
import { incidentAsLesson } from '@/features/learning/incident-lesson'
import { incidentRepository, type PublishedIncidentSummary } from '@/features/learning/incident-repository'
import { INCIDENT_MEMBERS_ONLY_CLASS, INCIDENTS_TITLE, incidentJsonLd, incidentMetadata } from '@/features/learning/incident-seo'
import { learnerCourseRepository, type LearnerCourse } from '@/features/learning/learner-course-repository'
import { learnerQuizRepository, type LearnerQuiz } from '@/features/learning/learner-quiz-repository'
import { courseVideoSource, type LessonMediaSource } from '@/features/learning/lesson-media-source'
import { authHrefWithReturn } from '@/lib/auth/return-path'
import { createMediaReadUrl } from '@/lib/aws/storage'
import { cdnImageSrc } from '@/lib/media-cdn/media-cdn'

/**
 * Incident Investigation (owner, 26 Dec): one incident's own page. MEMBERS ONLY: signed out, the page shows the cover,
 * title, incident type, short intro, key facts, Share and a "Sign up free to watch the full video" box, and nothing else.
 * The session is checked on the server BEFORE any lesson is read, so a signed-out response (HTML, flight data, JSON-LD)
 * never holds the video address, the captions or the article text: they are never loaded for it. Any signed-in member
 * watches the video (with captions), reads "What to learn" and the whole article, with no extra step; the quiz still
 * makes its free enrolment silently when they start it (incident-actions.ts), and a member who already took it sees
 * their result. The page stays public (src/lib/auth/cognito-proxy.ts) for link previews and search, and is never
 * cached in a shared cache (it is not in src/lib/http/public-page-cache.ts): every load is rendered for its visitor.
 * Sign up and sign in come back here (the `next=` return path, kept through the email check and onboarding).
 */

type IncidentPageProps = { params: Promise<{ slug: string }> }

/** The course row and key facts only: no lesson. All a signed-out visitor's page (and the metadata) reads. */
const loadSummary = cache((slug: string) => incidentRepository.getPublishedIncidentSummary(slug))
/** The video, captions and article too: only ever called for a signed-in member. */
const loadMemberIncident = cache((slug: string) => incidentRepository.getPublishedIncident(slug))

export async function generateMetadata({ params }: IncidentPageProps): Promise<Metadata> {
  const incident = await loadSummary((await params).slug)
  if (!incident) return { title: `Not found · ${INCIDENTS_TITLE}`, robots: { index: false } }
  return incidentMetadata(incident)
}

const signArticleImage = async (path: string) => cdnImageSrc(path, 1600) ?? createMediaReadUrl(path)

function learnerLesson(course: LearnerCourse | null, lessonId: string | undefined) {
  if (!course || !lessonId) return null
  for (const section of course.sections) {
    const lesson = section.lessons.find((item) => item.id === lessonId)
    if (lesson) return lesson.isAvailable ? lesson : null
  }
  return null
}

type QuizState =
  | { kind: 'start' }
  | { kind: 'revoked' }
  | { kind: 'locked' }
  | { kind: 'open'; quiz: LearnerQuiz; completed: boolean }

function KeyFacts({ facts }: { facts: IncidentFacts }) {
  const rows = [
    ['Date', facts.date?.label],
    ['Place', facts.place],
    ['Ship type', facts.shipType],
    ['Result', facts.result],
  ].filter((row): row is [string, string] => Boolean(row[1]))
  if (!rows.length) return null
  return (
    <section aria-labelledby="incident-facts-heading" className="rounded-2xl border border-mist-200 bg-white p-5">
      <h2 id="incident-facts-heading" className="text-card-title font-bold text-navy-950">Key facts</h2>
      <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-meta font-semibold text-muted">{label}</dt>
            <dd className="mt-0.5 text-sm font-semibold text-navy-950">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export default async function IncidentPage({ params }: IncidentPageProps) {
  const { slug } = await params
  const summary = await loadSummary(slug)
  if (!summary) return notFound()
  const path = incidentPath(summary.course.slug)
  // Members only: the session first. Signed out, no lesson is ever read for this response.
  const user = await getVerifiedUser()

  return (
    <MainLandmark className="mx-auto w-full max-w-page-narrow">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(incidentJsonLd(summary)) }} />
      <Link href={INCIDENTS_PATH} className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-ocean-700 hover:underline">
        <ArrowLeft aria-hidden="true" className="size-4" /> Back to {INCIDENTS_TITLE}
      </Link>

      {user ? <MemberIncident view={await loadMemberView(slug, user.id)} path={path} /> : <SignedOutIncident incident={publicIncident(summary)} path={path} />}
    </MainLandmark>
  )
}

/** The only fields a signed-out visitor's page is built from (not even "What to learn"). */
type PublicIncident = { title: string; description: string; thumbnailPath: string | null; facts: IncidentFacts }

function publicIncident({ course, facts }: PublishedIncidentSummary): PublicIncident {
  return { title: course.title, description: course.description, thumbnailPath: course.thumbnailPath, facts }
}

function IncidentHeader({ incident, path }: { incident: PublicIncident; path: string }) {
  const { title, description, facts } = incident
  return (
    <header>
      {facts.incidentType ? <p className="text-sm font-bold text-amber-800">{facts.incidentType}</p> : null}
      <div className="mt-1 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <h1 className="text-2xl font-bold tracking-tight text-navy-950 sm:text-3xl">{title}</h1>
        <IncidentShareButton title={title} path={path} />
      </div>
      {description ? <p className="mt-3 text-[15px] leading-7 text-muted">{description}</p> : null}
    </header>
  )
}

/** Signed out: cover, title, type, short intro, key facts, Share and the sign-up box. Built from the course row only. */
function SignedOutIncident({ incident, path }: { incident: PublicIncident; path: string }) {
  const { title, thumbnailPath, facts } = incident
  return (
    <article className="mt-1 space-y-6">
      <IncidentHeader incident={incident} path={path} />

      <div className="relative aspect-video overflow-hidden rounded-2xl bg-gradient-to-br from-navy-950 via-navy-900 to-teal-800">
        {thumbnailPath ? (
          <Image unoptimized fill priority sizes="(min-width: 768px) 768px, 100vw" src={`/api/learning-media/${thumbnailPath}`} alt={`${title}: cover image`} className="object-cover" />
        ) : null}
        <span aria-hidden="true" className="absolute left-1/2 top-1/2 grid size-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-navy-950/85 text-white shadow-md">
          <Play className="ml-0.5 size-6 fill-current" />
        </span>
      </div>

      <section aria-labelledby="incident-members-heading" data-testid="incident-members-box" className={`${INCIDENT_MEMBERS_ONLY_CLASS} rounded-2xl border border-teal-200 bg-teal-50/60 p-5 sm:p-7`}>
        <h2 id="incident-members-heading" className="text-section-title font-bold text-navy-950">Sign up free to watch the full video</h2>
        <p className="mt-2 text-sm leading-6 text-muted">
          Members watch the video with captions, read the full write-up of what happened and what to learn, and take the short quiz. It’s free.
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <Link href={authHrefWithReturn('/auth/sign-up', path)} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-navy-950 px-5 text-sm font-bold text-white transition hover:bg-navy-900">
            <UserPlus aria-hidden="true" className="size-4" /> Sign up
          </Link>
          <Link href={authHrefWithReturn('/auth/sign-in', path)} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-mist-200 bg-white px-5 text-sm font-bold text-navy-950 transition hover:border-teal-300">
            <LogIn aria-hidden="true" className="size-4" /> Sign in
          </Link>
        </div>
      </section>

      {hasIncidentFacts(facts) ? <KeyFacts facts={facts} /> : null}
      <IncidentSource facts={facts} />
    </article>
  )
}

/** What a signed-in member's page shows. Only ever loaded once getVerifiedUser has found a member. */
async function loadMemberView(slug: string, userId: string) {
  const incident = await loadMemberIncident(slug)
  if (!incident) return notFound()
  const { course, video, article } = incident

  // A member who already started the quiz: their progress is recorded as before (the video and the article).
  const access = incident.quiz ? await incidentRepository.memberQuizAccess(userId, course.id).catch(() => null) : null
  const learnerCourse = access === 'open' ? await learnerCourseRepository.getLearnerCourse(userId, course.slug).catch(() => null) : null
  const memberVideo = learnerLesson(learnerCourse, video?.id)
  const memberArticle = learnerLesson(learnerCourse, article?.id)

  const [videoSource, articleHtml, quizState] = await Promise.all([
    video?.lessonType === 'video' && video.assetPath
      ? courseVideoSource(video.assetPath, memberVideo ? 'lesson' : 'preview').catch((): LessonMediaSource | null => null)
      : Promise.resolve(null),
    article?.articleFormat === 'html' && article.articleBody ? renderArticleHtml(article.articleBody, signArticleImage) : Promise.resolve(null),
    (async (): Promise<QuizState | null> => {
      if (!incident.quiz) return null
      if (access === null) return { kind: 'start' }
      if (access === 'revoked') return { kind: 'revoked' }
      const quiz = await learnerQuizRepository.getQuizForLearner(userId, course.slug, incident.quiz.lessonId).catch(() => null)
      if (!quiz) return { kind: 'locked' }
      return { kind: 'open', quiz, completed: learnerLesson(learnerCourse, incident.quiz.lessonId)?.completed ?? false }
    })(),
  ])
  return { incident, memberVideo, memberArticle, videoSource, articleHtml, quizState }
}

/** Signed in: the video (with captions), key facts, what to learn, the whole article and the quiz. */
function MemberIncident({ view, path }: { view: Awaited<ReturnType<typeof loadMemberView>>; path: string }) {
  const { incident, memberVideo, memberArticle, videoSource, articleHtml, quizState } = view
  const { course, video, article, facts } = incident
  const result = quizState?.kind === 'open' ? incidentQuizResult(quizState.quiz.attemptHistory) : null

  return (
    <article className="mt-1 space-y-6">
      <IncidentHeader incident={publicIncident(incident)} path={path} />

      {video ? (
        <section aria-label="Video" className={INCIDENT_MEMBERS_ONLY_CLASS}>
          {memberVideo ? (
            <MaterialPlayer lesson={memberVideo} slug={course.slug} mediaUrl={videoSource?.url ?? null} mediaStream={videoSource?.stream ?? null} mediaExpiresAt={videoSource?.expiresAt ?? null} quiz={null} />
          ) : (
            <MaterialBody lesson={incidentAsLesson(video)} slug={course.slug} mediaUrl={videoSource?.url ?? null} mediaStream={videoSource?.stream ?? null} quiz={null} preview />
          )}
        </section>
      ) : null}

      {hasIncidentFacts(facts) ? <KeyFacts facts={facts} /> : null}

      <div className={`${INCIDENT_MEMBERS_ONLY_CLASS} space-y-6`}>
        {course.learningOutcomes.length ? (
          <section aria-labelledby="incident-learn-heading" className="rounded-2xl border border-mist-200 bg-white p-5">
            <h2 id="incident-learn-heading" className="text-card-title font-bold text-navy-950">What to learn</h2>
            <ul className="mt-3 space-y-2">
              {course.learningOutcomes.map((outcome) => (
                <li key={outcome} className="flex gap-2 text-sm leading-6 text-navy-950">
                  <CheckCircle2 aria-hidden="true" className="mt-1 size-4 shrink-0 text-teal-700" /> {outcome}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {article ? (
          <section aria-labelledby="incident-article-heading">
            <h2 id="incident-article-heading" className="text-section-title font-bold text-navy-950">What happened and what to learn</h2>
            <div className="mt-3 rounded-2xl border border-mist-200 bg-white p-5 sm:p-7" data-testid="incident-article">
              {memberArticle ? (
                <MaterialPlayer lesson={memberArticle} slug={course.slug} mediaUrl={null} quiz={null} articleHtml={articleHtml} />
              ) : (
                <MaterialBody lesson={incidentAsLesson(article)} slug={course.slug} mediaUrl={null} quiz={null} articleHtml={articleHtml} preview />
              )}
            </div>
          </section>
        ) : null}

        {quizState ? (
          <section id="quiz" aria-labelledby="incident-quiz-heading" className="scroll-mt-24 rounded-2xl border border-mist-200 bg-white p-5 sm:p-7">
            <h2 id="incident-quiz-heading" className="text-section-title font-bold text-navy-950">Quiz</h2>
            {result ? <p className="mt-2 text-sm font-bold text-teal-800">{incidentQuizResultLabel(result)}</p> : null}
            <div className="mt-4">
              {quizState.kind === 'start' ? (
                <div>
                  <p className="mb-4 text-sm leading-6 text-muted">Check what you took from this incident with a few short questions.</p>
                  <IncidentQuizStart slug={course.slug} />
                </div>
              ) : quizState.kind === 'revoked' ? (
                <p className="text-sm leading-6 text-muted">The quiz isn’t open for your account. Please contact Sea N Shore support.</p>
              ) : quizState.kind === 'locked' ? (
                <p className="text-sm leading-6 text-muted">The quiz opens once you have watched the video and read the summary above.</p>
              ) : (
                <IncidentQuizWording>
                  <QuizLessonActivity quiz={quizState.quiz} slug={course.slug} lessonId={quizState.quiz.lessonId} initiallyCompleted={quizState.completed} />
                </IncidentQuizWording>
              )}
            </div>
          </section>
        ) : null}
      </div>

      <IncidentSource facts={facts} />
    </article>
  )
}

function IncidentSource({ facts }: { facts: IncidentFacts }) {
  const { source, sourceUrl } = facts
  if (!source && !sourceUrl) return null
  return (
    <p className="text-sm text-muted">
      <span className="font-semibold text-navy-950">Source: </span>
      {sourceUrl ? (
        <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-ocean-700 hover:underline">
          {source ?? 'Official report'} <ExternalLink aria-hidden="true" className="size-3.5" />
        </a>
      ) : source}
    </p>
  )
}
