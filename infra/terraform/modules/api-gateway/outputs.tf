output "url" {
  description = "Public base URL."
  value       = local.custom_domain ? "https://${var.domain_name}" : aws_api_gateway_stage.this.invoke_url
}

output "target_group_arn" {
  value = aws_lb_target_group.app.arn
}

output "nlb_security_group_id" {
  value = aws_security_group.nlb.id
}

output "nlb_arn_suffix" {
  value = aws_lb.this.arn_suffix
}

output "target_group_arn_suffix" {
  value = aws_lb_target_group.app.arn_suffix
}

output "rest_api_id" {
  value = aws_api_gateway_rest_api.this.id
}

output "rest_api_name" {
  value = aws_api_gateway_rest_api.this.name
}

output "stage_name" {
  value = aws_api_gateway_stage.this.stage_name
}

output "access_log_group_name" {
  value = aws_cloudwatch_log_group.access.name
}

output "web_acl_arn" {
  value = aws_wafv2_web_acl.this.arn
}
