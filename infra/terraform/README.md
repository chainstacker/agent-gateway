# AWS deployment (Terraform)

Deploys agent-gateway to **ECS Fargate** behind **Amazon API Gateway (REST) + AWS WAF**, with **RDS Postgres** for the audit log and **ElastiCache (Valkey)** for shared rate limits.

```
client ─► Route 53 ─► API Gateway (REST, regional, TLS, custom domain)
                        │  AWS WAF · throttling · route allowlist · body validation
                        │  access logs · X-Ray · request ID forwarded as X-Request-Id
                        ▼
                     VPC link ─► internal NLB (private subnets)
                                   ▼ :8080
                     ECS Fargate tasks (private subnets, no public IP, read-only rootfs, non-root)
                       │            │             │               │
                       │            │             │               └─► NAT ─► public web (fetch_url)
                       │            │             └─► VPC endpoints: Bedrock, ECR, Logs, Secrets Manager
                       │            └─► ElastiCache Valkey (database subnets, TLS + auth token)
                       └─► RDS Postgres (database subnets, TLS required, Multi-AZ)
```

## Layout

```
infra/terraform/
├── bootstrap/              # one-time: KMS-encrypted, versioned S3 bucket for state
├── modules/                # reusable building blocks: inputs in, outputs out, no environment logic
│   ├── kms/                # customer-managed key with rotation
│   ├── network/            # VPC, 3 subnet tiers, NAT, flow logs, VPC endpoints
│   ├── ecr/                # immutable, scanned, KMS-encrypted image repository
│   ├── rds/                # Postgres, RDS-managed password, TLS-only parameter group
│   ├── elasticache/        # Valkey with TLS, auth token, failover
│   ├── secrets/            # Secrets Manager entries the task needs
│   ├── api-gateway/        # REST API (OpenAPI), VPC link, internal NLB, WAF, custom domain
│   ├── ecs-service/        # cluster, task definition, service, IAM roles, autoscaling
│   └── monitoring/         # SNS, alarms, security metric filters on app logs
├── environments/
│   ├── dev/                # root module: cheap, single-AZ data stores
│   └── prod/               # root module: highly available
└── scripts/                # bootstrap.sh, put-secrets.sh, deploy.sh <env> <tag>
```

Each environment is its own root module with its own state file. Both call the same modules; they differ only in a `sizing` block at the top of `main.tf`, so the difference between dev and prod fits on one screen. Changing a module affects both, and CI validates both.

| Setting | dev | prod |
|---|---|---|
| NAT gateways | 1 | 1 per AZ |
| Interface VPC endpoints | none (via NAT) | 5 |
| Tasks (min–max) | 1–2, 0.25 vCPU | 2–6, 0.5 vCPU |
| RDS | single-AZ, 3-day backups | Multi-AZ, 14-day backups |
| Valkey | 1 node | 2 nodes, automatic failover |
| API throttle | 10 rps / 20 burst | 50 rps / 100 burst |
| Deletion protection | off | on |

## Why API Gateway (REST), and what it adds

| Capability | How it's used here |
|---|---|
| **Route allowlist** | The OpenAPI document lists only the app's 10 real routes. Any other path or method gets a 404 from API Gateway and never reaches the VPC. CI checks these routes against the app's code. |
| **Request validation** | `/chat` and `/auth/login` bodies are validated at the edge (required fields, length limits that match the app). |
| **AWS WAF** | Managed rules (common exploits, known bad inputs, IP reputation) plus per-IP rate limits, stricter on `/auth/login`. WAF can attach to REST APIs, not HTTP APIs, which is why REST was chosen. |
| **Throttling** | Stage-wide rate and burst limits on top of the app's per-user limits. |
| **Consistent errors** | Gateway-generated errors (404, 400, 413, 429, 502, 504) use the app's JSON error shape and carry the request ID. |
| **Correlation** | API Gateway's request ID is forwarded as `X-Request-Id`, so edge access logs and app logs share one ID. |
| **Private origin** | The VPC link reaches an internal NLB. The service has no public endpoint at all, and the default `execute-api` URL is disabled when a custom domain is set. |

### Two consequences in the app

- **Timeout:** REST APIs stop waiting at 29 seconds by default, so ECS sets `CHAT_TIMEOUT_MS=28000`. The app answers with its own 504 before API Gateway does. Regional REST APIs can go higher after an AWS quota increase: raise `integration_timeout_ms` in the environment and the app's timeout follows.
- **Client IP:** API Gateway appends the real client IP to `X-Forwarded-For`. ECS sets `TRUST_PROXY=1`, so the app trusts only that one hop. A client can't spoof its IP to dodge the per-IP login limit, and a test covers this.

## Best practices applied

| Area | What's done |
|---|---|
| **Structure** | Bootstrap / modules / environments split; one state file per environment; S3 backend with native locking; pinned provider versions; default tags |
| **Network** | Database subnets have no internet route; tasks have no public IPs; the NLB is internal; default security group emptied; flow logs |
| **Identity** | Separate execution and task roles; the task can invoke **only the configured Bedrock model** and read only its DB secret; trust policies pin `aws:SourceAccount` / `aws:SourceArn` |
| **Secrets** | Secrets Manager with a customer KMS key. RDS generates and rotates its own master password, which is never in state; the app re-reads it at connect time. Your JWT key and accounts are set out-of-band, never in state. **No Bedrock API key at all** (IAM role). |
| **Encryption** | KMS at rest everywhere (RDS, ElastiCache, ECR, logs, secrets, SNS, state bucket). In transit: TLS at API Gateway, `rds.force_ssl` with a verified CA in the app, ElastiCache TLS. |
| **Containers** | Distroless non-root image, read-only root filesystem, all Linux capabilities dropped, init process, immutable ECR tags, scan on push, SBOM and provenance on build |
| **Logging** | API Gateway access logs record metadata only (no headers, bodies or query strings); full request tracing (`data_trace_enabled`) is off because it would log tokens; WAF logs redact `authorization` |
| **Reliability** | Multi-AZ RDS, Valkey failover, tasks spread across AZs, deployment circuit breaker with automatic rollback, CPU and memory autoscaling, deletion protection, final snapshot |
| **Alarms** | API 5xx, p95 latency near the timeout, unhealthy targets, memory, RDS CPU and storage, plus security signals from app logs: spikes in denied tool calls and failed logins, and any audit-log write failure |

## Prerequisites

- Terraform ≥ 1.10, AWS CLI v2, Docker with Buildx, Node 22 (to generate keys and accounts)
- **Bedrock model access** enabled for your model in the target region
- A Route 53 hosted zone for your domain. The web console needs a custom domain: without one, the `execute-api` URL adds a `/live` path prefix that the console doesn't expect, though the API itself still works there.

## First deployment

```bash
# 0. Once per AWS account: the state bucket
cd infra/terraform/bootstrap && terraform init && terraform apply && cd ..

# 1. Configure the environment
cd environments/prod
cp backend.hcl.example backend.hcl            # bucket name from step 0
cp terraform.tfvars.example terraform.tfvars  # domain, zone, public key, alarm email
cd ../..

# 2. Production keys and accounts (prints passwords once). Use different ones for dev.
(cd ../.. && npm run setup && npm run users -- --reset)
#    copy JWT_PUBLIC_KEY from the repository's .env into terraform.tfvars as jwt_public_key

# 3. Registry and secret containers, then fill the secrets
scripts/bootstrap.sh prod
scripts/put-secrets.sh prod

# 4. Build for ARM64, push with an immutable tag, create everything else
scripts/deploy.sh prod v1.0.0
```

Open the `app_url` output and sign in. Confirm the SNS email subscription if you set `alarm_email`. Repeat with `dev` for a second environment.

## Routine deploys

```bash
scripts/deploy.sh dev v1.0.1     # try it in dev first
scripts/deploy.sh prod v1.0.1
```

ECS starts new tasks, waits for health checks, then drains the old ones; a failed rollout rolls back automatically. `image_tag` is a required variable, so a manual `terraform apply` must pass the tag that's currently deployed: `terraform apply -var image_tag=v1.0.1`. Each environment has its own ECR repository, so promoting an image to prod means building and pushing it again with `deploy.sh prod`.

## Operations

| Task | How |
|---|---|
| Rotate login passwords | `npm run users -- --reset`, `scripts/put-secrets.sh <env>`, then `aws ecs update-service --cluster <c> --service <s> --force-new-deployment` |
| Rotate the JWT signing key | New keys with `npm run setup` (after removing `.keys/`), update `jwt_public_key`, `put-secrets.sh`, deploy. Existing tokens stop working. |
| Read metrics | Token in the `metrics_token_secret_arn` secret; `curl -H "authorization: Bearer $T" $APP_URL/metrics` |
| App logs | `aws logs tail $(terraform output -raw app_log_group) --follow` |
| Edge logs | `aws logs tail $(terraform output -raw api_access_log_group) --follow` (one JSON line per request, same `requestId` as the app logs) |
| Debug a task | Set `enable_execute_command = true`, apply, then `aws ecs execute-command`. The image has no shell. Turn it off afterwards. |

## Cost (us-east-1, approximate, before Bedrock usage)

| Item | dev | prod |
|---|---|---|
| Fargate (ARM64) | ~$8 | ~$30 |
| API Gateway REST ($3.50 per million requests) | ~$1 | usage |
| Internal NLB | ~$18 | ~$18 |
| NAT gateways | ~$35 | ~$70 |
| Interface endpoints | – | ~$75 |
| RDS db.t4g.micro | ~$15 | ~$30 (Multi-AZ) |
| ElastiCache cache.t4g.micro | ~$12 | ~$25 |
| WAF | ~$10 | ~$10 + requests |
| KMS, Secrets Manager, CloudWatch | ~$8 | ~$12 |
| **Total** | **≈ $105** | **≈ $270** |

## Teardown

```bash
cd environments/dev
terraform destroy -var image_tag=<current>
```

Prod has deletion protection on RDS and the NLB. Set `deletion_protection = false` in its `sizing` block, apply, then destroy. The RDS final snapshot is kept; delete it by hand if you don't need it. Secrets have a 7-day recovery window and KMS keys a 30-day deletion window. The state bucket has `prevent_destroy`.

## Known limitations

- **Not yet run through `terraform validate` or `plan`.** The author's environment couldn't download Terraform. Every file was parsed, every module input, output and reference was cross-checked, alignment matches `terraform fmt`, and the API's OpenAPI document was validated against the OpenAPI 3.0 schema. CI's `terraform validate` matrix and Trivy scan are the first full check, and your first `plan` is the second. Expect an occasional argument to need a nudge.
- The app connects to RDS as the master user. Next: a least-privilege application role created by a migration, or IAM database authentication (already enabled on the instance).
- No CI/CD deploy pipeline. Add a GitHub OIDC role per environment, scoped to that environment's ECR repository and state.
- Chats that need many tool steps can exceed 28 seconds. If that happens often, request the API Gateway timeout quota increase, or move `/chat` to an asynchronous job API.
- The API Gateway CloudWatch role is one per account and region. If another stack already manages it, set `manage_account_cloudwatch_role = false` on the `api` module.
