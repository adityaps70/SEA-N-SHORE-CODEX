terraform {
  required_version = ">= 1.9.0"

  backend "s3" {}

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
    # Round P3 (B7): the CloudFront media signing key (media-cdn.tf).
    tls = {
      source  = "hashicorp/tls"
      version = "~> 4.0"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

variable "aws_region" {
  description = "Primary AWS region."
  type        = string
  default     = "ap-south-1"
}

variable "project_name" {
  description = "Short project identifier."
  type        = string
  default     = "sea-n-shore"
}

variable "environment" {
  description = "Deployment environment."
  type        = string
  default     = "staging"
}

variable "ecr_repository_name" {
  description = "Existing ECR repository created by bootstrap."
  type        = string
  default     = "sea-n-shore"
}

variable "image_tag" {
  description = "Existing ECR image tag for the initial ECS task definition."
  type        = string
}

variable "site_url" {
  description = "Public Sea N Shore URL baked into and exposed to the application."
  type        = string
}

variable "certificate_arn" {
  description = "Optional ACM certificate ARN for HTTPS. Leave blank for initial ALB HTTP staging."
  type        = string
  default     = ""
}

variable "allowed_ingress_cidrs" {
  # Round 14 (1.4): no longer used. The ALB's own group has no ingress; CloudFront reaches it through
  # alb_cloudfront (the origin-facing prefix list on 443). Kept so existing variable files still load.
  description = "Unused since Round 14 (1.4); the ALB accepts only CloudFront."
  type        = list(string)
  default     = []
}

variable "task_cpu" {
  description = "Fargate CPU units."
  type        = number
  default     = 512
}

variable "task_memory" {
  description = "Fargate memory in MiB (Round 13: 2048; the deploy workflow never copies below it)."
  type        = number
  default     = 2048
}

variable "desired_count" {
  description = "Initial ECS desired task count (Round 13: two tasks so one OOM or deploy never empties the target group)."
  type        = number
  default     = 2
}

variable "min_capacity" {
  description = "Minimum ECS task count for autoscaling (Round 13: never scale in below two tasks)."
  type        = number
  default     = 2
}

variable "max_capacity" {
  description = "Maximum ECS task count for autoscaling (Round P3: 8, scaling on requests per task as well as CPU and memory)."
  type        = number
  default     = 8
}

data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_caller_identity" "current" {}

data "aws_ecr_repository" "app" {
  name = var.ecr_repository_name
}

locals {
  name_prefix    = "${var.project_name}-${var.environment}"
  container_name = "web"
  common_tags = {
    Project     = "Sea N Shore"
    Environment = var.environment
    ManagedBy   = "Terraform"
  }
}

resource "aws_vpc" "app" {
  cidr_block           = "10.40.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = merge(local.common_tags, { Name = "${local.name_prefix}-vpc" })
}

resource "aws_internet_gateway" "app" {
  vpc_id = aws_vpc.app.id
  tags   = merge(local.common_tags, { Name = "${local.name_prefix}-igw" })
}

resource "aws_subnet" "public_a" {
  vpc_id                  = aws_vpc.app.id
  cidr_block              = "10.40.10.0/24"
  availability_zone       = data.aws_availability_zones.available.names[0]
  map_public_ip_on_launch = true

  tags = merge(local.common_tags, { Name = "${local.name_prefix}-public-a" })
}

resource "aws_subnet" "public_b" {
  vpc_id                  = aws_vpc.app.id
  cidr_block              = "10.40.20.0/24"
  availability_zone       = data.aws_availability_zones.available.names[1]
  map_public_ip_on_launch = true

  tags = merge(local.common_tags, { Name = "${local.name_prefix}-public-b" })
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.app.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.app.id
  }

  tags = merge(local.common_tags, { Name = "${local.name_prefix}-public" })
}

resource "aws_route_table_association" "public_a" {
  subnet_id      = aws_subnet.public_a.id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table_association" "public_b" {
  subnet_id      = aws_subnet.public_b.id
  route_table_id = aws_route_table.public.id
}

resource "aws_security_group" "alb" {
  name        = "${local.name_prefix}-alb"
  description = "Public ingress to the Sea N Shore ALB"
  vpc_id      = aws_vpc.app.id

  # Round 14 (1.4): no direct ingress at all; CloudFront reaches the ALB through alb_cloudfront.
  # An explicit empty list removes the old inline rules (zero dynamic blocks would leave them).
  ingress = []

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = merge(local.common_tags, { Name = "${local.name_prefix}-alb" })
}

resource "aws_security_group" "ecs" {
  name        = "${local.name_prefix}-ecs"
  description = "Only the ALB may reach the Sea N Shore web tasks"
  vpc_id      = aws_vpc.app.id

  ingress {
    description     = "Next.js from ALB"
    from_port       = 3000
    to_port         = 3000
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = merge(local.common_tags, { Name = "${local.name_prefix}-ecs" })
}

resource "aws_lb" "app" {
  name               = substr("${local.name_prefix}-alb", 0, 32)
  internal           = false
  load_balancer_type = "application"
  # Round 14 (1.4): alb_cloudfront admits CloudFront's origin-facing range on 443.
  security_groups = [aws_security_group.alb.id, aws_security_group.alb_cloudfront.id]
  subnets         = [aws_subnet.public_a.id, aws_subnet.public_b.id]

  # Round 14 (2.14): no accidental deletion, malformed header names dropped, access logs kept.
  enable_deletion_protection = true
  drop_invalid_header_fields = true
  idle_timeout               = 60

  access_logs {
    bucket  = aws_s3_bucket.alb_logs.id
    prefix  = "alb"
    enabled = true
  }

  # The ALB writes a test object when logging is enabled, so the bucket policy must exist first.
  depends_on = [aws_s3_bucket_policy.alb_logs]

  tags = local.common_tags
}

resource "aws_lb_target_group" "app" {
  name        = substr("${local.name_prefix}-web", 0, 32)
  port        = 3000
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.app.id

  deregistration_delay = 30

  health_check {
    enabled             = true
    healthy_threshold   = 2
    unhealthy_threshold = 3
    interval            = 30
    timeout             = 10
    # Round 14 (1.5): a cheap liveness route instead of rendering the sign-in page.
    path     = "/api/health/live"
    protocol = "HTTP"
    matcher  = "200"
  }

  tags = local.common_tags
}

# Round 14 (1.4): the plain-HTTP forward listener on port 80 is gone; CloudFront reaches the ALB
# only through aws_lb_listener.origin_https.

resource "aws_lb_listener" "http_redirect" {
  count = var.certificate_arn != "" ? 1 : 0

  load_balancer_arn = aws_lb.app.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"

    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener" "https" {
  count = var.certificate_arn != "" ? 1 : 0

  load_balancer_arn = aws_lb.app.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

resource "aws_cloudwatch_log_group" "app" {
  name = "/ecs/${local.name_prefix}/web"
  # Round 14 (3.11): 90 days of web logs for incident and abuse investigation.
  retention_in_days = 90
  tags              = local.common_tags
}

resource "aws_ecs_cluster" "app" {
  name = local.name_prefix

  # Round DB (cost, owner-approved 11 Nov): Container Insights off (its 88 custom metrics were most of the CloudWatch
  # bill). The two alarms that read it moved to free metrics (scripts/aws/cost-trim-infra.sh).
  setting {
    name  = "containerInsights"
    value = "disabled"
  }

  tags = local.common_tags
}

resource "aws_iam_role" "ecs_execution" {
  name = "${local.name_prefix}-ecs-execution"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = "ecs-tasks.amazonaws.com"
        }
        Action = "sts:AssumeRole"
      }
    ]
  })

  tags = local.common_tags
}

resource "aws_iam_role_policy_attachment" "ecs_execution" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "ecs_task" {
  name = "${local.name_prefix}-ecs-task"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = "ecs-tasks.amazonaws.com"
        }
        Action = "sts:AssumeRole"
      }
    ]
  })

  tags = local.common_tags
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${local.name_prefix}-web"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = tostring(var.task_cpu)
  memory                   = tostring(var.task_memory)
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([
    {
      name      = local.container_name
      image     = "${data.aws_ecr_repository.app.repository_url}:${var.image_tag}"
      essential = true

      portMappings = [
        {
          containerPort = 3000
          hostPort      = 3000
          protocol      = "tcp"
        }
      ]

      environment = [
        { name = "NEXT_PUBLIC_SITE_URL", value = var.site_url },
        { name = "AWS_COGNITO_REGION", value = var.aws_region },
        { name = "AWS_COGNITO_USER_POOL_ID", value = aws_cognito_user_pool.app.id },
        { name = "AWS_COGNITO_CLIENT_ID", value = aws_cognito_user_pool_client.web.id },
        { name = "AWS_COGNITO_DOMAIN", value = aws_cognito_user_pool_domain.custom.domain },
        { name = "AWS_COGNITO_GOOGLE_ENABLED", value = tostring(var.enable_google_identity_provider) },
        { name = "AWS_MEDIA_BUCKET", value = aws_s3_bucket.app["media"].bucket },
        { name = "REALTIME_WEBSOCKET_URL", value = local.realtime_websocket_url },
        { name = "AURORA_HOST", value = aws_rds_cluster.aurora.endpoint },
        { name = "AURORA_PORT", value = tostring(aws_rds_cluster.aurora.port) },
        { name = "AURORA_DATABASE", value = aws_rds_cluster.aurora.database_name },
        { name = "AURORA_SECRET_ARN", value = local.aurora_master_secret_arn },
        { name = "AURORA_SSL", value = "true" },
        { name = "NODE_ENV", value = "production" },
        { name = "PORT", value = "3000" },
        { name = "HOSTNAME", value = "0.0.0.0" },
        { name = "TURNSTILE_SITE_KEY", value = var.turnstile_site_key }
      ]

      secrets = [
        {
          name      = "AURORA_USER"
          valueFrom = "${local.aurora_master_secret_arn}:username::"
        },
        {
          name      = "AURORA_PASSWORD"
          valueFrom = "${local.aurora_master_secret_arn}:password::"
        },
        {
          name      = "REALTIME_TICKET_SECRET"
          valueFrom = aws_secretsmanager_secret.realtime_ticket.arn
        },
        {
          name      = "NEWSLETTER_TOKEN_SECRET"
          valueFrom = aws_secretsmanager_secret.newsletter_token.arn
        },
        {
          name      = "HEALTH_CHECK_TOKEN"
          valueFrom = aws_secretsmanager_secret.health_check_token.arn
        },
        # Sign-up protection (signup-protection.tf): SSM SecureString parameters.
        {
          name      = "TURNSTILE_SECRET_KEY"
          valueFrom = aws_ssm_parameter.signup_turnstile_secret.arn
        },
        {
          name      = "SIGNUP_TICKET_KEY"
          valueFrom = aws_ssm_parameter.signup_ticket_key.arn
        },
        {
          name      = "SIGNUP_TEST_RUN_KEY"
          valueFrom = aws_ssm_parameter.signup_test_run_key.arn
        },
        # SEO Google connection (seo-google-secrets.tf): connect / disconnect on Admin > SEO.
        {
          name      = "GOOGLE_SEO_OAUTH_CLIENT_ID"
          valueFrom = aws_ssm_parameter.seo_google_oauth_client_id.arn
        },
        {
          name      = "GOOGLE_SEO_OAUTH_CLIENT_SECRET"
          valueFrom = aws_ssm_parameter.seo_google_oauth_client_secret.arn
        },
        {
          name      = "GOOGLE_SEO_TOKEN_KEY"
          valueFrom = local.seo_google_token_key_arn
        }
      ]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.app.name
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "web"
        }
      }

      healthCheck = {
        command = [
          "CMD-SHELL",
          "node -e \"fetch('http://127.0.0.1:3000/api/health/live').then(r=>process.exit(r.status<400?0:1)).catch(()=>process.exit(1))\""
        ]
        interval    = 30
        timeout     = 10
        retries     = 3
        startPeriod = 60
      }

      linuxParameters = {
        initProcessEnabled = true
      }

      readonlyRootFilesystem = false
      stopTimeout            = 30
    }
  ])

  depends_on = [
    aws_iam_role_policy.ecs_execution_aurora_secret,
    aws_iam_role_policy.ecs_execution_realtime_ticket_secret,
    aws_iam_role_policy.ecs_execution_newsletter_token_secret,
    aws_iam_role_policy.ecs_execution_health_check_token_secret,
    aws_iam_role_policy.ecs_execution_signup_parameters,
    aws_iam_role_policy.ecs_execution_seo_google_parameters,
    aws_iam_role_policy.ecs_task_aurora_secret,
    aws_iam_role_policy.ecs_task_media,
    aws_iam_role_policy.ecs_task_cognito_admin
  ]

  tags = local.common_tags
}

resource "aws_ecs_service" "web" {
  name             = "${local.name_prefix}-web"
  cluster          = aws_ecs_cluster.app.id
  task_definition  = aws_ecs_task_definition.web.arn
  desired_count    = var.desired_count
  launch_type      = "FARGATE"
  platform_version = "LATEST"

  # Round 14 (2.14): ECS Exec is off. The staging deploy sets --disable-execute-command and verifies
  # it; this matches so no Terraform run turns it back on.
  enable_execute_command = false

  health_check_grace_period_seconds  = 90
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = [aws_subnet.public_a.id, aws_subnet.public_b.id]
    security_groups  = [aws_security_group.ecs.id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = local.container_name
    container_port   = 3000
  }

  depends_on = [
    aws_lb_listener.origin_https,
    aws_lb_listener.http_redirect,
    aws_lb_listener.https
  ]

  lifecycle {
    ignore_changes = [task_definition, desired_count]
  }

  tags = local.common_tags
}

resource "aws_appautoscaling_target" "web" {
  max_capacity = var.max_capacity
  min_capacity = var.min_capacity
  # Built from names rather than resource references (same value) so a targeted plan of the
  # scaling and alarm resources does not pull in the service and its task definition.
  resource_id        = "service/${local.name_prefix}/${local.name_prefix}-web"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"
}

resource "aws_appautoscaling_policy" "cpu" {
  name               = "${local.name_prefix}-cpu"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.web.resource_id
  scalable_dimension = aws_appautoscaling_target.web.scalable_dimension
  service_namespace  = aws_appautoscaling_target.web.service_namespace

  target_tracking_scaling_policy_configuration {
    target_value       = 60
    scale_in_cooldown  = 120
    scale_out_cooldown = 60

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}

output "alb_dns_name" {
  value = aws_lb.app.dns_name
}

output "alb_http_url" {
  value = "http://${aws_lb.app.dns_name}"
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.app.name
}

output "ecs_service_name" {
  value = aws_ecs_service.web.name
}

output "ecs_task_definition_family" {
  value = aws_ecs_task_definition.web.family
}

output "ecs_container_name" {
  value = local.container_name
}

output "cloudwatch_log_group" {
  value = aws_cloudwatch_log_group.app.name
}

output "ecr_repository_url" {
  value = data.aws_ecr_repository.app.repository_url
}
