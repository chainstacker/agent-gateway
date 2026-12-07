variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  description = "Private subnets for the tasks."
  type        = list(string)
}

variable "ingress_security_group_id" {
  description = "Security group of the load balancer allowed to reach the tasks."
  type        = string
}

variable "target_group_arn" {
  type = string
}

variable "database_subnet_cidrs" {
  description = "Where RDS and ElastiCache live (egress on 5432/6379)."
  type        = list(string)
}

variable "app_port" {
  type    = number
  default = 8080
}

variable "image" {
  description = "Full image reference, repository:tag."
  type        = string
}

variable "cpu_architecture" {
  type    = string
  default = "ARM64"
  validation {
    condition     = contains(["ARM64", "X86_64"], var.cpu_architecture)
    error_message = "Use ARM64 or X86_64."
  }
}

variable "cpu" {
  type    = number
  default = 512
}

variable "memory" {
  type    = number
  default = 1024
}

variable "desired_count" {
  type    = number
  default = 2
}

variable "min_capacity" {
  type    = number
  default = 2
}

variable "max_capacity" {
  type    = number
  default = 6
}

variable "environment" {
  description = "Non-secret container environment variables."
  type        = map(string)
}

variable "secrets" {
  description = "Container secrets: list of { name, valueFrom }."
  type        = list(object({ name = string, valueFrom = string }))
}

variable "secret_arns" {
  description = "Secrets the execution role may read at task start."
  type        = list(string)
}

variable "db_secret_arn" {
  description = "RDS-managed master secret, read by the app at runtime."
  type        = string
}

variable "bedrock_model_id" {
  type = string
}

variable "kms_key_arn" {
  type = string
}

variable "enable_execute_command" {
  type    = bool
  default = false
}

variable "log_retention_days" {
  type    = number
  default = 30
}
