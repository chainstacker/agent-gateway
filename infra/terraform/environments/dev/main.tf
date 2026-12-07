# Development: single-AZ data stores, no interface endpoints, small task count.
# Compare with environments/prod, which differs only in this block.
locals {
  environment = "dev"
  sizing = {
    vpc_cidr            = "10.50.0.0/16"
    az_count            = 2 # RDS and ElastiCache subnet groups need at least two AZs
    single_nat_gateway  = true
    interface_endpoints = [] # traffic to AWS APIs goes through the NAT gateway instead (saves ~$75/month)
    task_cpu            = 256
    task_memory         = 512
    desired_count       = 1
    min_capacity        = 1
    max_capacity        = 2
    db_instance_class   = "db.t4g.micro"
    db_multi_az         = false
    db_backup_days      = 3
    cache_node_count    = 1
    throttle_rate       = 10
    throttle_burst      = 20
    log_retention_days  = 14
    deletion_protection = false # dev can be torn down freely
  }
}

# ------------------------------------------------------------------
# Everything below is identical across environments.
# ------------------------------------------------------------------
locals {
  name                   = "${var.project}-${local.environment}"
  app_port               = 8080
  integration_timeout_ms = 29000 # REST API default maximum
  max_message_chars      = 4000
}

module "kms" {
  source = "../../modules/kms"
  name   = local.name
}

module "network" {
  source              = "../../modules/network"
  name                = local.name
  vpc_cidr            = local.sizing.vpc_cidr
  az_count            = local.sizing.az_count
  single_nat_gateway  = local.sizing.single_nat_gateway
  interface_endpoints = local.sizing.interface_endpoints
  kms_key_arn         = module.kms.key_arn
  log_retention_days  = local.sizing.log_retention_days
}

module "ecr" {
  source      = "../../modules/ecr"
  name        = local.name
  kms_key_arn = module.kms.key_arn
}

module "api" {
  source                 = "../../modules/api-gateway"
  name                   = local.name
  vpc_id                 = module.network.vpc_id
  vpc_cidr               = module.network.vpc_cidr
  private_subnet_ids     = module.network.private_subnet_ids
  app_port               = local.app_port
  kms_key_arn            = module.kms.key_arn
  domain_name            = var.domain_name
  route53_zone_id        = var.route53_zone_id
  integration_timeout_ms = local.integration_timeout_ms
  max_message_chars      = local.max_message_chars
  throttle_rate_limit    = local.sizing.throttle_rate
  throttle_burst_limit   = local.sizing.throttle_burst
  deletion_protection    = local.sizing.deletion_protection
  log_retention_days     = local.sizing.log_retention_days
}

module "database" {
  source                     = "../../modules/rds"
  name                       = local.name
  vpc_id                     = module.network.vpc_id
  subnet_ids                 = module.network.database_subnet_ids
  allowed_security_group_ids = [module.app.security_group_id]
  kms_key_arn                = module.kms.key_arn
  instance_class             = local.sizing.db_instance_class
  multi_az                   = local.sizing.db_multi_az
  backup_retention_days      = local.sizing.db_backup_days
  deletion_protection        = local.sizing.deletion_protection
}

module "cache" {
  source                     = "../../modules/elasticache"
  name                       = local.name
  vpc_id                     = module.network.vpc_id
  subnet_ids                 = module.network.database_subnet_ids
  allowed_security_group_ids = [module.app.security_group_id]
  kms_key_arn                = module.kms.key_arn
  node_count                 = local.sizing.cache_node_count
  log_retention_days         = local.sizing.log_retention_days
}

module "secrets" {
  source       = "../../modules/secrets"
  name         = local.name
  kms_key_arn  = module.kms.key_arn
  enable_login = var.enable_login
  redis_url    = module.cache.url
}

module "app" {
  source                    = "../../modules/ecs-service"
  name                      = local.name
  vpc_id                    = module.network.vpc_id
  subnet_ids                = module.network.private_subnet_ids
  database_subnet_cidrs     = module.network.database_subnet_cidrs
  ingress_security_group_id = module.api.nlb_security_group_id
  target_group_arn          = module.api.target_group_arn
  app_port                  = local.app_port
  image                     = "${module.ecr.repository_url}:${var.image_tag}"
  cpu                       = local.sizing.task_cpu
  memory                    = local.sizing.task_memory
  desired_count             = local.sizing.desired_count
  min_capacity              = local.sizing.min_capacity
  max_capacity              = local.sizing.max_capacity
  bedrock_model_id          = var.bedrock_model_id
  kms_key_arn               = module.kms.key_arn
  secrets                   = module.secrets.container_secrets
  secret_arns               = module.secrets.secret_arns
  db_secret_arn             = module.database.master_secret_arn
  enable_execute_command    = var.enable_execute_command
  log_retention_days        = local.sizing.log_retention_days

  environment = merge(
    {
      NODE_ENV               = "production"
      PORT                   = tostring(local.app_port)
      TRUST_PROXY            = "1" # API Gateway is the one proxy that appends the real client IP
      LOG_LEVEL              = "info"
      LLM_PROVIDER           = "bedrock"
      AWS_REGION             = var.region
      BEDROCK_MODEL_ID       = var.bedrock_model_id
      JWT_PUBLIC_KEY         = var.jwt_public_key
      JWT_ISSUER             = var.jwt_issuer
      JWT_AUDIENCE           = var.jwt_audience
      UI_ENABLED             = "true"
      MAX_MESSAGE_CHARS      = tostring(local.max_message_chars)
      CHAT_TIMEOUT_MS        = tostring(local.integration_timeout_ms - 1000) # answer before API Gateway gives up
      PGHOST                 = module.database.address
      PGPORT                 = tostring(module.database.port)
      PGDATABASE             = module.database.db_name
      PGUSER                 = module.database.username
      DB_SSL_MODE            = "verify-full"
      DB_SSL_CA_FILE         = "/app/certs/rds-global-bundle.pem"
      DB_PASSWORD_SECRET_ARN = module.database.master_secret_arn
    },
    var.app_environment,
  )
}

module "monitoring" {
  source                  = "../../modules/monitoring"
  name                    = local.name
  metric_namespace        = "${var.project}/security"
  kms_key_arn             = module.kms.key_arn
  alarm_email             = var.alarm_email
  rest_api_name           = module.api.rest_api_name
  stage_name              = module.api.stage_name
  integration_timeout_ms  = local.integration_timeout_ms
  nlb_arn_suffix          = module.api.nlb_arn_suffix
  target_group_arn_suffix = module.api.target_group_arn_suffix
  ecs_cluster_name        = module.app.cluster_name
  ecs_service_name        = module.app.service_name
  app_log_group_name      = module.app.log_group_name
  db_identifier           = module.database.identifier
}
