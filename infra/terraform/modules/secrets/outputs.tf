output "container_secrets" {
  description = "ECS container 'secrets' entries (environment variable name -> secret ARN)."
  value = concat(
    [
      { name = "METRICS_TOKEN", valueFrom = aws_secretsmanager_secret.metrics_token.arn },
      { name = "REDIS_URL", valueFrom = aws_secretsmanager_secret.redis_url.arn },
    ],
    var.enable_login ? [
      { name = "JWT_PRIVATE_KEY", valueFrom = aws_secretsmanager_secret.jwt_private_key[0].arn },
      { name = "AUTH_USERS", valueFrom = aws_secretsmanager_secret.auth_users[0].arn },
    ] : [],
  )
}

output "secret_arns" {
  description = "Every secret the task execution role must read at startup."
  value = concat(
    [aws_secretsmanager_secret.metrics_token.arn, aws_secretsmanager_secret.redis_url.arn],
    aws_secretsmanager_secret.jwt_private_key[*].arn,
    aws_secretsmanager_secret.auth_users[*].arn,
  )
}

output "to_set" {
  description = "Secrets you fill with scripts/put-secrets.sh."
  value = {
    jwt_private_key = try(aws_secretsmanager_secret.jwt_private_key[0].arn, null)
    auth_users      = try(aws_secretsmanager_secret.auth_users[0].arn, null)
  }
}

output "metrics_token_arn" {
  value = aws_secretsmanager_secret.metrics_token.arn
}
