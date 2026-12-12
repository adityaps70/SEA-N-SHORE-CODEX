# SEO round 1 (10): the Google Search Console connection and PageSpeed keys, in free SSM SecureString parameters
# (standard tier, the AWS managed aws/ssm key, so no KMS grant is needed), injected by ECS at task start:
#   oauth-client-id       Google Cloud OAuth client id (Web application). Web task and outbox worker.
#   oauth-client-secret   That client's secret. Web task and outbox worker.
#   token-key             Seals the connected account's refresh token (google-connection.ts). Web task and outbox
#                         worker read the SAME parameter, so both open what the other sealed. NOT managed here: the
#                         guarded runner (scripts/aws/seo-google-secrets-infra.sh) creates it once inside AWS with a
#                         random value nobody sees, so the value never enters the Terraform state or any log.
#   pagespeed-api-key     PageSpeed Insights API key (optional; raises the quota). Outbox worker only.
#   service-account-json  Search Console service account JSON key (optional fallback). Outbox worker only.
# The four below start as the placeholder and the owner pastes the real values in the AWS console; Terraform never
# overwrites them (ignore_changes = [value]). While a parameter holds the placeholder the app treats it as unset
# (src/features/seo-dashboard/google-config.ts, configuredValue).

locals {
  seo_google_parameter_prefix = "/${var.project_name}/${var.environment}/seo-google"
  seo_google_ssm_placeholder  = "set-in-aws-console"
  seo_google_token_key_name   = "${local.seo_google_parameter_prefix}/token-key"
  seo_google_token_key_arn    = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter${local.seo_google_token_key_name}"
}

resource "aws_ssm_parameter" "seo_google_oauth_client_id" {
  name        = "${local.seo_google_parameter_prefix}/oauth-client-id"
  description = "Google OAuth client id for Sea N Shore Admin > SEO (Connect Google account). Set by the owner in the AWS console."
  type        = "SecureString"
  tier        = "Standard"
  value       = local.seo_google_ssm_placeholder
  tags        = local.common_tags

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "seo_google_oauth_client_secret" {
  name        = "${local.seo_google_parameter_prefix}/oauth-client-secret"
  description = "Google OAuth client secret for Sea N Shore Admin > SEO (Connect Google account). Set by the owner in the AWS console."
  type        = "SecureString"
  tier        = "Standard"
  value       = local.seo_google_ssm_placeholder
  tags        = local.common_tags

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "seo_google_pagespeed_api_key" {
  name        = "${local.seo_google_parameter_prefix}/pagespeed-api-key"
  description = "PageSpeed Insights API key for the Sea N Shore SEO worker (optional). Set by the owner in the AWS console."
  type        = "SecureString"
  tier        = "Standard"
  value       = local.seo_google_ssm_placeholder
  tags        = local.common_tags

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "seo_google_service_account_json" {
  name        = "${local.seo_google_parameter_prefix}/service-account-json"
  description = "Search Console service account JSON key for the Sea N Shore SEO worker (optional fallback). Set by the owner in the AWS console."
  type        = "SecureString"
  tier        = "Standard"
  value       = local.seo_google_ssm_placeholder
  tags        = local.common_tags

  lifecycle {
    ignore_changes = [value]
  }
}

# ECS injects the values at task start (web task and outbox worker share this execution role), so only the execution
# role reads them, and only these five.
resource "aws_iam_role_policy" "ecs_execution_seo_google_parameters" {
  name = "${local.name_prefix}-seo-google-parameters"
  role = aws_iam_role.ecs_execution.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ReadSeoGoogleParameters"
        Effect = "Allow"
        Action = ["ssm:GetParameters"]
        Resource = [
          aws_ssm_parameter.seo_google_oauth_client_id.arn,
          aws_ssm_parameter.seo_google_oauth_client_secret.arn,
          local.seo_google_token_key_arn,
          aws_ssm_parameter.seo_google_pagespeed_api_key.arn,
          aws_ssm_parameter.seo_google_service_account_json.arn
        ]
      }
    ]
  })
}

output "seo_google_parameter_names" {
  description = "SSM parameters the SEO Google connection reads (the owner sets all but token-key in the console)."
  value = {
    oauth_client_id      = aws_ssm_parameter.seo_google_oauth_client_id.name
    oauth_client_secret  = aws_ssm_parameter.seo_google_oauth_client_secret.name
    token_key            = local.seo_google_token_key_name
    pagespeed_api_key    = aws_ssm_parameter.seo_google_pagespeed_api_key.name
    service_account_json = aws_ssm_parameter.seo_google_service_account_json.name
  }
}
