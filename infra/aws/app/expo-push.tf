# App push notifications (owner, 25 Dec 2026): the outbox worker sends the app pushes through Expo's push service
# (src/features/mobile-push/worker.ts) with the Expo access token, which the site owner stores in Secrets Manager as
# "sea-n-shore/expo-push" (created outside Terraform, so the token never enters Terraform state). Only the outbox
# worker reads it: the web task only registers phones and push switches and never sends. The trailing wildcard
# matches the random suffix Secrets Manager adds to the secret ARN. The secret uses the account's default
# Secrets Manager key, as the Resend secret does (resend.tf), so no KMS grant is needed. No monthly cost.
# Released with .github/workflows/aws-expo-push-secret-policy.yml.

locals {
  expo_push_secret_arn_pattern = "arn:aws:secretsmanager:ap-south-1:310356785722:secret:sea-n-shore/expo-push*"
}

resource "aws_iam_role_policy" "outbox_worker_expo_push_secret" {
  name = "${local.name_prefix}-expo-push-secret-runtime"
  role = aws_iam_role.outbox_worker.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ReadExpoPushAccessToken"
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = local.expo_push_secret_arn_pattern
      }
    ]
  })
}
