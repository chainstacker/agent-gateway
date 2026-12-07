variable "project" {
  description = "Name prefix for all resources."
  type        = string
  default     = "agent-gateway"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,20}$", var.project))
    error_message = "Use 3-21 lowercase letters, digits or hyphens."
  }
}

variable "region" {
  description = "AWS region. Must offer Bedrock and the chosen model."
  type        = string
  default     = "us-east-1"
}

variable "repository_url" {
  description = "Source repository, recorded as a tag."
  type        = string
  default     = "unknown"
}

variable "domain_name" {
  description = "Public hostname for the API, e.g. agent.example.com. Needed for the web console."
  type        = string
  default     = ""
}

variable "route53_zone_id" {
  description = "Route 53 hosted zone for domain_name."
  type        = string
  default     = ""
}

variable "image_tag" {
  description = "Image tag in this environment's ECR repository. Tags are immutable."
  type        = string
}

variable "bedrock_model_id" {
  description = "Bedrock model ID or cross-region inference profile ID."
  type        = string
  default     = "us.anthropic.claude-sonnet-4-5-20250929-v1:0"
}

variable "jwt_public_key" {
  description = "Base64-encoded PEM Ed25519 public key (not secret). JWT_PUBLIC_KEY from .env."
  type        = string
  validation {
    condition     = can(regex("PUBLIC KEY", base64decode(var.jwt_public_key)))
    error_message = "Must be a base64-encoded PEM public key."
  }
}

variable "jwt_issuer" {
  type    = string
  default = "agent-gateway"
}

variable "jwt_audience" {
  type    = string
  default = "agent-gateway"
}

variable "enable_login" {
  description = "Username/password login. The service then holds the JWT signing key (in Secrets Manager)."
  type        = bool
  default     = true
}

variable "alarm_email" {
  description = "Email for alarm notifications. Empty to skip."
  type        = string
  default     = ""
}

variable "app_environment" {
  description = "Extra non-secret container environment variables, e.g. { RATE_LIMIT_MAX = \"20\" }."
  type        = map(string)
  default     = {}
}

variable "enable_execute_command" {
  description = "Allow ECS Exec into tasks (break-glass debugging)."
  type        = bool
  default     = false
}
