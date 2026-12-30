# Dec 2026 (owner-approved, draft): iPhone videos in the feed.
#
# Members' iPhone videos (QuickTime .mov, HEVC, HDR/Dolby Vision) are converted to an SDR H.264 .mp4 by the SAME
# MediaConvert role, queue and outbox worker as course videos (media-transcode.tf). These two policies only add the
# feed's own keys, as separate resources so the course policies stay exactly as they are verified today:
# - MediaConvert may read a feed original (<member>/<post>/<object>.mov) and write its MP4 next to it (.mp4).
# - The outbox worker may check that MP4 (head and read its first bytes), give it its media CDN copy (m/f/), delete
#   the original 7 days later once the MP4 has been checked, and cancel a feed job stuck for more than 30 minutes.
# Nothing here starts anything: the worker converts only when its task also has FEED_VIDEO_CONVERSION_ENABLED=true.
#
# Cost (AWS Elemental MediaConvert, Basic tier, Mumbai, US$0.0075 per normalized minute): the app caps feed videos at
# 300 minutes a month; a 720p output at up to 30 frames a second counts as 2 normalized minutes per minute, so at most
# 300 x 2 x 0.0075 = US$4.50 (about Rs 396) a month, plus about Rs 10 a month of S3 for originals kept 7 days.
# If AWS bills HDR tone mapping at the Professional tier, the most is about twice that (about Rs 790).

resource "aws_iam_role_policy" "mediaconvert_feed_video" {
  name = "${local.name_prefix}-mediaconvert-feed-video"
  role = aws_iam_role.mediaconvert.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ReadFeedVideoOriginals"
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = "${aws_s3_bucket.app["media"].arn}/*/*/*.mov"
      },
      {
        Sid      = "WriteConvertedFeedVideos"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.app["media"].arn}/*/*/*.mp4"
      }
    ]
  })
}

resource "aws_iam_role_policy" "outbox_worker_feed_video" {
  name = "${local.name_prefix}-outbox-worker-feed-video"
  role = aws_iam_role.outbox_worker.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "CheckConvertedFeedVideos"
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = ["${aws_s3_bucket.app["media"].arn}/*/*/*.mp4", "${aws_s3_bucket.app["media"].arn}/m/f/*"]
      },
      {
        Sid      = "CopyConvertedFeedVideosForTheCdn"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.app["media"].arn}/m/f/*"
      },
      {
        Sid      = "DeleteCheckedFeedVideoOriginals"
        Effect   = "Allow"
        Action   = ["s3:DeleteObject"]
        Resource = "${aws_s3_bucket.app["media"].arn}/*/*/*.mov"
      },
      {
        Sid      = "CancelStuckFeedVideoJobs"
        Effect   = "Allow"
        Action   = ["mediaconvert:CancelJob"]
        Resource = "arn:aws:mediaconvert:${var.aws_region}:${data.aws_caller_identity.current.account_id}:jobs/*"
      }
    ]
  })
}
