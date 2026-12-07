# Application secrets in Secrets Manager, encrypted with the environment's KMS key.
#
# Generated here (and therefore present in the encrypted state): the metrics token
# and the Redis URL. Supplied by you out-of-band, never in state: the JWT signing key
# and login accounts. Terraform only creates them with a placeholder value, then
# ignores the value; scripts/put-secrets.sh sets the real one.

locals {
  placeholder = "SET_ME_WITH_put-secrets.sh"
}

resource "aws_secretsmanager_secret" "jwt_private_key" {
  count                   = var.enable_login ? 1 : 0
  name                    = "${var.name}/jwt-private-key"
  description             = "Base64 PEM Ed25519 private key that signs login tokens"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.recovery_window_days
}

resource "aws_secretsmanager_secret_version" "jwt_private_key" {
  count         = var.enable_login ? 1 : 0
  secret_id     = aws_secretsmanager_secret.jwt_private_key[0].id
  secret_string = local.placeholder
  lifecycle { ignore_changes = [secret_string] }
}

resource "aws_secretsmanager_secret" "auth_users" {
  count                   = var.enable_login ? 1 : 0
  name                    = "${var.name}/auth-users"
  description             = "Login accounts: username:role:scrypt-hash, comma separated"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.recovery_window_days
}

resource "aws_secretsmanager_secret_version" "auth_users" {
  count         = var.enable_login ? 1 : 0
  secret_id     = aws_secretsmanager_secret.auth_users[0].id
  secret_string = local.placeholder
  lifecycle { ignore_changes = [secret_string] }
}

resource "random_password" "metrics_token" {
  length  = 40
  special = false
}

resource "aws_secretsmanager_secret" "metrics_token" {
  name                    = "${var.name}/metrics-token"
  description             = "Bearer token for GET /metrics"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.recovery_window_days
}

resource "aws_secretsmanager_secret_version" "metrics_token" {
  secret_id     = aws_secretsmanager_secret.metrics_token.id
  secret_string = random_password.metrics_token.result
}

resource "aws_secretsmanager_secret" "redis_url" {
  name                    = "${var.name}/redis-url"
  description             = "rediss:// URL including the ElastiCache auth token"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.recovery_window_days
}

resource "aws_secretsmanager_secret_version" "redis_url" {
  secret_id     = aws_secretsmanager_secret.redis_url.id
  secret_string = var.redis_url
}
