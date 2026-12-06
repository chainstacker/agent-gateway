# agent-gateway

A small HTTP service that runs a tool-using LLM agent and is safe to put in front of real users.

- **Stack:** Node 22, TypeScript, Fastify, AWS Bedrock (Converse API) or an offline mock model
- **Tools:** `fetch_url` (safe, SSRF-hardened) and `read_file` (risky, sandboxed, scope-gated)
- **Security:** EdDSA JWTs, per-user rate limits, taint-based prompt-injection containment, redacted structured logs
- **Ops:** distroless non-root image, `docker compose up` with Redis, GitHub Actions (lint, test, audit, secret scan, image build + Trivy), Railway config

---

## Run it in under five minutes

Requires Node 22+ (only for key generation and minting test tokens) and Docker.

```bash
npm ci
npm run setup              # creates .keys/ (Ed25519 keypair) and .env with the PUBLIC key filled in
docker compose up --build  # app on :8080 plus Redis for shared rate limits
```

By default `LLM_PROVIDER=mock`, so it works offline. To use a real model, set these in `.env` and restart:

```bash
LLM_PROVIDER=bedrock
AWS_REGION=us-east-1
AWS_BEARER_TOKEN_BEDROCK=<your Bedrock API key>   # or AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
BEDROCK_MODEL_ID=us.anthropic.claude-sonnet-4-5-20250929-v1:0
```

Without Docker: `npm run dev` (uses `.env`, in-memory rate limits).

### Try it

```bash
USER_TOKEN=$(npm run -s token -- --sub alice)                                 # scope: chat
ADMIN_TOKEN=$(npm run -s token -- --sub admin --scope "chat tools:read_file")  # may read files

chat() { curl -s localhost:8080/chat -H "authorization: Bearer $1" -H 'content-type: application/json' -d "{\"message\":\"$2\"}" | jq; }

chat "$USER_TOKEN"  "read file notes.txt"           # read_file denied: missing scope
chat "$ADMIN_TOKEN" "read file notes.txt"           # allowed
chat "$ADMIN_TOKEN" "read file poisoned.md"         # file tries to exfiltrate via fetch_url: denied
chat "$USER_TOKEN"  "fetch http://169.254.169.254/" # SSRF: blocked
```

Other endpoints: `GET /healthz` (liveness), `GET /readyz` (checks Redis), `GET /metrics` (Prometheus; requires `METRICS_TOKEN` if one is set).

### Tests

```bash
npm test
npm run lint && npm run typecheck
```

---

## How it works

```
client ──► Fastify ──► onRequest: verify JWT (EdDSA, pinned alg, iss/aud/exp/max-age)
                   ──► preHandler: rate limit keyed on user.sub (Redis or memory)
                   ──► agent loop (max steps, max tool calls, timeout)
                          │  LLM: Bedrock Converse | Mock
                          ▼
                       policy.authorize(user, tool, taint)   ◄── code, not prompt
                          │ allow            │ deny → returned to model as an error
                          ▼
                       tool.run()  ──► output wrapped in <tool_output>, taint updated
```

The model is treated as a component that can be fully compromised by anything it reads. Scope, taint, and SSRF checks all happen in code. Once `fetch_url` output is in context, `read_file` is disabled for the rest of that request. Once `read_file` output is in context, `fetch_url` is disabled.

---

## Threat model

**Assets:** sandbox file contents; the Bedrock credential and AWS bill; the internal network the service runs in; user conversations; service availability.

**Attackers:** an anonymous caller, an authenticated low-privilege user, and anyone who controls content the agent reads.

| Threat | Defence | Where |
|---|---|---|
| Forged or replayed tokens | EdDSA with the alg pinned; iss/aud/exp/iat required | `auth/jwt.ts` |
| Privilege escalation to `read_file` | Scope checked in code at call time | `agent/policy.ts` |
| Injection leading to a file read or exfiltration | Taint rules above | `policy.ts` |
| Sandbox escape | Path checks, realpath containment, read-only mount | `tools/readFile.ts` |
| SSRF | http(s) on 80/443 only; DNS checked at connect time | `tools/ssrf.ts` |
| Cost or availability abuse | Per-user rate limit, body and step caps | `server.ts` |
| Secrets leaking into logs | Allowlisted serializer and redaction | `observability/logger.ts` |
| Container breakout impact | Distroless, non-root, read-only rootfs, dropped capabilities | `Dockerfile` |

---

## Deploying on Railway

1. Push the repo, then in Railway choose **New Project → Deploy from GitHub repo**. `railway.json` uses the Dockerfile and `/healthz`.
2. Add a Redis service and set `REDIS_URL=${{Redis.REDIS_URL}}` on the app.
3. Set `JWT_PUBLIC_KEY`, `JWT_ISSUER`, `JWT_AUDIENCE`, `LLM_PROVIDER=bedrock`, `AWS_REGION`, and the Bedrock credential. Mint tokens locally. The private key stays off the server.
