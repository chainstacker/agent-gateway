variable "name" {
  type = string
}

variable "kms_key_arn" {
  type = string
}

variable "enable_login" {
  description = "Create containers for the JWT signing key and login accounts."
  type        = bool
  default     = true
}

variable "redis_url" {
  description = "rediss:// URL from the elasticache module."
  type        = string
  sensitive   = true
}

variable "recovery_window_days" {
  type    = number
  default = 7
}
