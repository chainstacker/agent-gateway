# REST API defined by an OpenAPI document.
#
# Only the service's real routes exist. Anything else is answered by API Gateway
# itself (404) and never reaches the VPC. /chat and /auth/login bodies are
# validated at the edge against the same limits the app enforces. Every request
# is forwarded with API Gateway's request ID as X-Request-Id, so edge access
# logs and app logs share one correlation ID.

locals {
  custom_domain = var.domain_name != "" && var.route53_zone_id != ""
  backend       = "http://${aws_lb.this.dns_name}"

  forward_request_id = { "integration.request.header.x-request-id" = "context.requestId" }

  simple_routes = [
    { path = "/", method = "get", params = [] },
    { path = "/docs", method = "get", params = [] },
    { path = "/ui/{file}", method = "get", params = ["file"] },
    { path = "/healthz", method = "get", params = [] },
    { path = "/readyz", method = "get", params = [] },
    { path = "/metrics", method = "get", params = [] },
    { path = "/auth/config", method = "get", params = [] },
    { path = "/admin/audit", method = "get", params = [] },
    { path = "/checkpoints", method = "get", params = [] },
  ]

  body_routes = [
    { path = "/auth/login", method = "post", model = "LoginRequest" },
    { path = "/chat", method = "post", model = "ChatRequest" },
  ]

  proxied = { default = { description = "Proxied from the service" } }

  # API Gateway-generated errors use the app's error shape: {"error":{code,message},"requestId"}.
  error_template = "{\"error\":{\"code\":\"%s\",\"message\":%s},\"requestId\":\"$context.requestId\"}"

  fixed_status_errors = {
    MISSING_AUTHENTICATION_TOKEN = { status = 404, code = "not_found", message = "Not found" } # unknown route or method
    BAD_REQUEST_BODY             = { status = 400, code = "bad_request", message = "Invalid request body" }
    BAD_REQUEST_PARAMETERS       = { status = 400, code = "bad_request", message = "Invalid request parameters" }
    REQUEST_TOO_LARGE            = { status = 413, code = "payload_too_large", message = "Request too large" }
    WAF_FILTERED                 = { status = 403, code = "forbidden", message = "Request blocked" }
    ACCESS_DENIED                = { status = 403, code = "forbidden", message = "Forbidden" }
    THROTTLED                    = { status = 429, code = "rate_limited", message = "Too many requests. Try again shortly." }
    INTEGRATION_TIMEOUT          = { status = 504, code = "timeout", message = "The agent took too long to respond" }
    INTEGRATION_FAILURE          = { status = 502, code = "upstream_error", message = "The service is unavailable" }
  }

  passthrough_status_errors = {
    DEFAULT_4XX = "bad_request"
    DEFAULT_5XX = "upstream_error"
  }

  gateway_response_headers = { "gatewayresponse.header.x-request-id" = "context.requestId" }

  openapi = {
    openapi = "3.0.1"
    info    = { title = var.name, version = "1.0" }

    paths = merge(
      {
        for r in local.simple_routes : r.path => {
          (r.method) = {
            parameters                              = [for p in r.params : { name = p, in = "path", required = true, schema = { type = "string" } }]
            responses                               = local.proxied
            "x-amazon-apigateway-request-validator" = "params"
            "x-amazon-apigateway-integration" = {
              type                = "http_proxy"
              httpMethod          = upper(r.method)
              uri                 = "${local.backend}${r.path}"
              connectionType      = "VPC_LINK"
              connectionId        = aws_api_gateway_vpc_link.this.id
              timeoutInMillis     = var.integration_timeout_ms
              passthroughBehavior = "when_no_match"
              requestParameters   = merge(local.forward_request_id, { for p in r.params : "integration.request.path.${p}" => "method.request.path.${p}" })
            }
          }
        }
      },
      {
        for r in local.body_routes : r.path => {
          (r.method) = {
            requestBody = {
              required = true
              content  = { "application/json" = { schema = { "$ref" = "#/components/schemas/${r.model}" } } }
            }
            responses                               = local.proxied
            "x-amazon-apigateway-request-validator" = "body"
            "x-amazon-apigateway-integration" = {
              type                = "http_proxy"
              httpMethod          = upper(r.method)
              uri                 = "${local.backend}${r.path}"
              connectionType      = "VPC_LINK"
              connectionId        = aws_api_gateway_vpc_link.this.id
              timeoutInMillis     = var.integration_timeout_ms
              passthroughBehavior = "when_no_match"
              requestParameters   = local.forward_request_id
            }
          }
        }
      },
    )

    components = {
      schemas = {
        ChatRequest = {
          type       = "object"
          required   = ["message"]
          properties = { message = { type = "string", minLength = 1, maxLength = var.max_message_chars } }
        }
        LoginRequest = {
          type     = "object"
          required = ["username", "password"]
          properties = {
            username = { type = "string", minLength = 1, maxLength = 64 }
            password = { type = "string", minLength = 1, maxLength = 256 }
          }
        }
      }
    }

    "x-amazon-apigateway-request-validators" = {
      body   = { validateRequestBody = true, validateRequestParameters = true }
      params = { validateRequestBody = false, validateRequestParameters = true }
    }

    "x-amazon-apigateway-gateway-responses" = merge(
      {
        for k, v in local.fixed_status_errors : k => {
          statusCode         = v.status
          responseParameters = local.gateway_response_headers
          responseTemplates  = { "application/json" = format(local.error_template, v.code, jsonencode(v.message)) }
        }
      },
      {
        for k, code in local.passthrough_status_errors : k => {
          responseParameters = local.gateway_response_headers
          responseTemplates  = { "application/json" = format(local.error_template, code, "$context.error.messageString") }
        }
      },
    )
  }
}

resource "aws_api_gateway_rest_api" "this" {
  name                         = var.name
  description                  = "Public entry point for ${var.name}"
  body                         = jsonencode(local.openapi)
  put_rest_api_mode            = "overwrite"
  disable_execute_api_endpoint = local.custom_domain # with a domain, all traffic must use it

  endpoint_configuration {
    types = ["REGIONAL"]
  }
}

resource "aws_api_gateway_deployment" "this" {
  rest_api_id = aws_api_gateway_rest_api.this.id

  triggers = {
    redeployment = sha1(aws_api_gateway_rest_api.this.body)
  }

  lifecycle {
    create_before_destroy = true
  }
}

# ---- Logging ----
data "aws_partition" "current" {}

resource "aws_iam_role" "cloudwatch" {
  count = var.manage_account_cloudwatch_role ? 1 : 0
  name  = "${var.name}-apigw-cloudwatch"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "apigateway.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "cloudwatch" {
  count      = var.manage_account_cloudwatch_role ? 1 : 0
  role       = aws_iam_role.cloudwatch[0].name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/service-role/AmazonAPIGatewayPushToCloudWatchLogs"
}

resource "aws_api_gateway_account" "this" {
  count               = var.manage_account_cloudwatch_role ? 1 : 0
  cloudwatch_role_arn = aws_iam_role.cloudwatch[0].arn
  depends_on          = [aws_iam_role_policy_attachment.cloudwatch]
}

resource "aws_cloudwatch_log_group" "access" {
  name              = "/aws/apigateway/${var.name}/access"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.kms_key_arn
}

# Pre-created so execution logs get retention and encryption instead of the defaults.
resource "aws_cloudwatch_log_group" "execution" {
  name              = "API-Gateway-Execution-Logs_${aws_api_gateway_rest_api.this.id}/${var.stage_name}"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.kms_key_arn
}

resource "aws_api_gateway_stage" "this" {
  rest_api_id          = aws_api_gateway_rest_api.this.id
  deployment_id        = aws_api_gateway_deployment.this.id
  stage_name           = var.stage_name
  xray_tracing_enabled = var.enable_xray

  # Metadata only: no headers, bodies or query strings (they can carry tokens).
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.access.arn
    format = jsonencode({
      requestId          = "$context.requestId"
      ip                 = "$context.identity.sourceIp"
      requestTime        = "$context.requestTime"
      httpMethod         = "$context.httpMethod"
      resourcePath       = "$context.resourcePath"
      status             = "$context.status"
      responseLength     = "$context.responseLength"
      latencyMs          = "$context.responseLatency"
      integrationLatency = "$context.integration.latency"
      integrationStatus  = "$context.integration.status"
      wafStatus          = "$context.waf.status"
      errorType          = "$context.error.responseType"
      userAgent          = "$context.identity.userAgent"
    })
  }

  depends_on = [aws_api_gateway_account.this, aws_cloudwatch_log_group.execution]
}

resource "aws_api_gateway_method_settings" "all" {
  rest_api_id = aws_api_gateway_rest_api.this.id
  stage_name  = aws_api_gateway_stage.this.stage_name
  method_path = "*/*"

  settings {
    metrics_enabled        = true
    logging_level          = "ERROR"
    data_trace_enabled     = false # would log full requests, including Authorization headers and bodies
    caching_enabled        = false
    throttling_rate_limit  = var.throttle_rate_limit
    throttling_burst_limit = var.throttle_burst_limit
  }
}

# ---- Custom domain (TLS) ----
resource "aws_acm_certificate" "this" {
  count             = local.custom_domain ? 1 : 0
  domain_name       = var.domain_name
  validation_method = "DNS"
  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "cert_validation" {
  for_each = local.custom_domain ? {
    for o in aws_acm_certificate.this[0].domain_validation_options : o.domain_name => o
  } : {}
  zone_id         = var.route53_zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "this" {
  count                   = local.custom_domain ? 1 : 0
  certificate_arn         = aws_acm_certificate.this[0].arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}

resource "aws_api_gateway_domain_name" "this" {
  count                    = local.custom_domain ? 1 : 0
  domain_name              = var.domain_name
  regional_certificate_arn = aws_acm_certificate_validation.this[0].certificate_arn
  security_policy          = "TLS_1_2"

  endpoint_configuration {
    types = ["REGIONAL"]
  }
}

resource "aws_api_gateway_base_path_mapping" "this" {
  count       = local.custom_domain ? 1 : 0
  api_id      = aws_api_gateway_rest_api.this.id
  stage_name  = aws_api_gateway_stage.this.stage_name
  domain_name = aws_api_gateway_domain_name.this[0].domain_name
}

resource "aws_route53_record" "this" {
  count   = local.custom_domain ? 1 : 0
  zone_id = var.route53_zone_id
  name    = var.domain_name
  type    = "A"

  alias {
    name                   = aws_api_gateway_domain_name.this[0].regional_domain_name
    zone_id                = aws_api_gateway_domain_name.this[0].regional_zone_id
    evaluate_target_health = false
  }
}
