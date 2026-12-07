variable "name" {
  type = string
}

variable "metric_namespace" {
  description = "Namespace for the app's security metrics, e.g. agent-gateway/security."
  type        = string
}

variable "kms_key_arn" {
  type = string
}

variable "alarm_email" {
  type    = string
  default = ""
}

variable "rest_api_name" {
  type = string
}

variable "stage_name" {
  type = string
}

variable "integration_timeout_ms" {
  type = number
}

variable "nlb_arn_suffix" {
  type = string
}

variable "target_group_arn_suffix" {
  type = string
}

variable "ecs_cluster_name" {
  type = string
}

variable "ecs_service_name" {
  type = string
}

variable "app_log_group_name" {
  type = string
}

variable "db_identifier" {
  type = string
}
