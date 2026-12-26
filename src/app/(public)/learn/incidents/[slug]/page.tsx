import { MainLandmark } from '@/components/layout/main-landmark'
import type { Metadata } from 'next'
import { cache } from 'react'
import Link from '@/components/navigation/intent-link'
import { notFound } from 'next/navigation'
import { ArrowLeft, CheckCircle2, ExternalLink, LogIn } from 'lucide-react'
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
import { incidentRepository, type PublishedIncident } from '@/features/learning/incident-repository'
import { incidentJsonLd, incidentMetadata } from '@/features/learning/incident-seo'
import { learnerCourseRepository, type LearnerCourse } from '@/features/learning/learner-course-repository'
import { learnerQuizRepository, type LearnerQuiz } from '@/features/learning/learner-quiz-repository'
import { courseVideoSource, type LessonMediaSource } from '@/features/learning/lesson-media-source'
import { authHrefWithReturn } from '@/lib/auth/return-path'
import { createMediaReadUrl } from '@/lib/aws/storage'
import { cdnImageSrc } from '@/lib/media-cdn/media-cdn'

/**
 * Incidents (owner, 26 Dec): one incident's own page. Anyone, signed out included, watches the video (with captions)
 * and reads the whole written article of a PUBLISHED incident, by the incident rule (not the lessons' "Free preview"
 * flag). The quiz needs a signed-in member: there is no separate step, the free enrolment underneath is made silently
 * when they start it (incident-actions.ts), and a member who already took it sees their result. Underneath it is the
 * same course, lessons, video, captions, article and quiz as before; nothing stored changes.
 */

type IncidentPageProps = { params: Promise<{ slug: string }> }

const loadIncident = cache((slug: string) => incidentRepository.getPublishedIncident(slug))

export async function generateMetadata({ params }: IncidentPageProps): Promise<Metadata> {
  const incident = await loadIncident((await params).slug)
  if (!incident) return { title: 'Incident not found', robots: { index: false } }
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
  | { kind: 'signed_out' }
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
  const incident = await loadIncident(slug)
  if (!incident) return notFound()
  const { course, video, article, facts } = incident
  const path = incidentPath(course.slug)
  const user = await getVerifiedUser()

  // A member who already started the quiz: their progress is recorded as before (the video and the article).
  const access = user && incident.quiz ? await incidentRepository.memberQuizAccess(user.id, course.id).catch(() => null) : null
  const learnerCourse = user && access === 'open' ? await learnerCourseRepository.getLearnerCourse(user.id, course.slug).catch(() => null) : null
  const memberVideo = learnerLesson(learnerCourse, video?.id)
  const memberArticle = learnerLesson(learnerCourse, article?.id)

  const [videoSource, articleHtml, quizState] = await Promise.all([
    video?.lessonType === 'video' && video.assetPath
      ? courseVideoSource(video.assetPath, memberVideo ? 'lesson' : 'preview').catch((): LessonMediaSource | null => null)
      : Promise.resolve(null),
    article?.articleFormat === 'html' && article.articleBody ? renderArticleHtml(article.articleBody, signArticleImage) : Promise.resolve(null),
    (async (): Promise<QuizState | null> => {
      if (!incident.quiz) return null
      if (!user) return { kind: 'signed_out' }
      if (access === null) return { kind: 'start' }
      if (access === 'revoked') return { kind: 'revoked' }
      const quiz = await learnerQuizRepository.getQuizForLearner(user.id, course.slug, incident.quiz.lessonId).catch(() => null)
      if (!quiz) return { kind: 'locked' }
      return { kind: 'open', quiz, completed: learnerLesson(learnerCourse, incident.quiz.lessonId)?.completed ?? false }
    })(),
  ])
  const result = quizState?.kind === 'open' ? incidentQuizResult(quizState.quiz.attemptHistory) : null

  return (
    <MainLandmark className="mx-auto w-full max-w-page-narrow">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(incidentJsonLd(incident)) }} />
      <Link href={INCIDENTS_PATH} className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-ocean-700 hover:underline">
        <ArrowLeft aria-hidden="true" className="size-4" /> Incident Investigation
      </Link>

      <article className="mt-1 space-y-6">
        <header>
          {facts.incidentType ? <p className="text-sm font-bold text-amber-800">{facts.incidentType}</p> : null}
          <div className="mt-1 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <h1 className="text-2xl font-bold tracking-tight text-navy-950 sm:text-3xl">{course.title}</h1>
            <IncidentShareButton title={course.title} path={path} />
          </div>
          {course.description ? <p className="mt-3 text-[15px] leading-7 text-muted">{course.description}</p> : null}
        </header>

        {video ? (
          <section aria-label="Video">
            {memberVideo ? (
              <MaterialPlayer lesson={memberVideo} slug={course.slug} mediaUrl={videoSource?.url ?? null} mediaStream={videoSource?.stream ?? null} mediaExpiresAt={videoSource?.expiresAt ?? null} quiz={null} />
            ) : (
              <MaterialBody lesson={incidentAsLesson(video)} slug={course.slug} mediaUrl={videoSource?.url ?? null} mediaStream={videoSource?.stream ?? null} quiz={null} preview />
            )}
          </section>
        ) : null}

        {hasIncidentFacts(facts) ? <KeyFacts facts={facts} /> : null}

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
              {quizState.kind === 'signed_out' ? (
                <div>
                  <p className="text-sm leading-6 text-muted">Check what you took from this incident with a few short questions.</p>
                  <Link href={authHrefWithReturn('/auth/sign-in', path)} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-navy-950 px-5 text-sm font-bold text-white transition hover:bg-navy-900">
                    <LogIn aria-hidden="true" className="size-4" /> Sign in to take the quiz
                  </Link>
                </div>
              ) : quizState.kind === 'start' ? (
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

        <IncidentSource incident={incident} />
      </article>
    </MainLandmark>
  )
}

function IncidentSource({ incident }: { incident: PublishedIncident }) {
  const { source, sourceUrl } = incident.facts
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
