output "app_url" {
  description = "Public URL (API Gateway custom domain, or the execute-api URL when no domain is set)."
  value       = module.api.url
}

output "ecr_repository_url" {
  value = module.ecr.repository_url
}

output "ecs_cluster" {
  value = module.app.cluster_name
}

output "ecs_service" {
  value = module.app.service_name
}

output "app_log_group" {
  value = module.app.log_group_name
}

output "api_access_log_group" {
  value = module.api.access_log_group_name
}

output "db_endpoint" {
  value = module.database.address
}

output "secrets_to_set" {
  description = "Fill these with scripts/put-secrets.sh before the first deploy (login enabled)."
  value       = module.secrets.to_set
}

output "metrics_token_secret_arn" {
  value = module.secrets.metrics_token_arn
}

output "alarm_topic_arn" {
  value = module.monitoring.alarm_topic_arn
}
