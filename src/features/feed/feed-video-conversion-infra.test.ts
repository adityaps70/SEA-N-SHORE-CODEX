import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * iPhone videos in the feed: the AWS permissions (infra/aws/app/feed-video-conversion.tf) are only the feed's own
 * keys and actions, separate from the course video policies, which stay exactly as they are.
 */
const feed = readFileSync('infra/aws/app/feed-video-conversion.tf', 'utf8')
const course = readFileSync('infra/aws/app/media-transcode.tf', 'utf8')

function policy(name: string) {
  const start = feed.indexOf(`resource "aws_iam_role_policy" "${name}"`)
  expect(start).toBeGreaterThanOrEqual(0)
  const next = feed.indexOf('resource "', start + 1)
  return feed.slice(start, next === -1 ? undefined : next)
}

describe('feed video conversion permissions', () => {
  it('lets MediaConvert read only feed originals (.mov) and write only their MP4s', () => {
    const mediaconvert = policy('mediaconvert_feed_video')
    expect(mediaconvert).toMatch(/role = aws_iam_role\.mediaconvert\.id/)
    expect(mediaconvert).toMatch(/Action\s+= \["s3:GetObject"\]\n\s+Resource = "\$\{aws_s3_bucket\.app\["media"\]\.arn\}\/\*\/\*\/\*\.mov"/)
    expect(mediaconvert).toMatch(/Action\s+= \["s3:PutObject"\]\n\s+Resource = "\$\{aws_s3_bucket\.app\["media"\]\.arn\}\/\*\/\*\/\*\.mp4"/)
    expect(mediaconvert.match(/Action/g)).toHaveLength(2)
  })

  it('lets the outbox worker check MP4s, copy them for the CDN, delete originals and cancel jobs, nothing more', () => {
    const worker = policy('outbox_worker_feed_video')
    expect(worker).toMatch(/role = aws_iam_role\.outbox_worker\.id/)
    const actions = [...worker.matchAll(/Action\s+= \[([^\]]+)\]/g)].map((match) => match[1])
    expect(actions).toEqual(['"s3:GetObject"', '"s3:PutObject"', '"s3:DeleteObject"', '"mediaconvert:CancelJob"'])
    expect(worker).toMatch(/s3:DeleteObject"\]\n\s+Resource = "\$\{aws_s3_bucket\.app\["media"\]\.arn\}\/\*\/\*\/\*\.mov"/)
    expect(worker).toMatch(/s3:PutObject"\]\n\s+Resource = "\$\{aws_s3_bucket\.app\["media"\]\.arn\}\/m\/f\/\*"/)
  })

  it('grants no wildcard actions or resources, and leaves the course policies untouched', () => {
    expect(feed).not.toMatch(/mediaconvert:\*|s3:\*|iam:|"\*"|Resource\s+= "\$\{aws_s3_bucket\.app\["media"\]\.arn\}\/\*"/)
    expect(course).toMatch(/Resource = "\$\{aws_s3_bucket\.app\["media"\]\.arn\}\/learning\/\*"/)
    expect(course).not.toMatch(/\.mov|feed/i)
  })

  it('states the monthly cost in rupees, at the Professional rate HDR tone mapping needs', () => {
    expect(feed).toMatch(/300 x 2 x 0\.012 = US\$7\.20 \(about Rs 634\) a month/)
    expect(feed).toMatch(/Dolby Vision add-on/)
  })
})
