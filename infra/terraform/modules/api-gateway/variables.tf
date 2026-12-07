variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "vpc_cidr" {
  type = string
}

variable "private_subnet_ids" {
  description = "Subnets for the internal NLB (same tier as the tasks)."
  type        = list(string)
}

variable "app_port" {
  type    = number
  default = 8080
}

variable "kms_key_arn" {
  type = string
}

variable "domain_name" {
  description = "Custom domain, e.g. agent.example.com. Required for the web console (the default execute-api URL adds a /<stage> path prefix). Empty = API-only on the execute-api URL."
  type        = string
  default     = ""
}

variable "route53_zone_id" {
  type    = string
  default = ""
}

variable "stage_name" {
  type    = string
  default = "live"
}

variable "integration_timeout_ms" {
  description = "API Gateway integration timeout. 29000 is the default maximum for REST APIs; regional APIs can go higher after an AWS quota increase."
  type        = number
  default     = 29000
  validation {
    condition     = var.integration_timeout_ms >= 50
    error_message = "Must be at least 50 ms."
  }
}

variable "max_message_chars" {
  description = "Mirrors the app's MAX_MESSAGE_CHARS so oversized bodies are rejected at the edge."
  type        = number
  default     = 4000
}

variable "throttle_rate_limit" {
  description = "Steady-state requests per second across the whole stage."
  type        = number
  default     = 50
}

variable "throttle_burst_limit" {
  type    = number
  default = 100
}

variable "waf_rate_limit_per_ip" {
  description = "Requests per 5 minutes per client IP before WAF blocks."
  type        = number
  default     = 1000
}

variable "waf_login_rate_limit_per_ip" {
  description = "Login requests per 5 minutes per client IP before WAF blocks."
  type        = number
  default     = 50
}

variable "enable_xray" {
  type    = bool
  default = true
}

variable "manage_account_cloudwatch_role" {
  description = "API Gateway's CloudWatch role is one per account and region. Set false if another stack already manages it."
  type        = bool
  default     = true
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "log_retention_days" {
  type    = number
  default = 30
}
