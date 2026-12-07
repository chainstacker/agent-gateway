#!/usr/bin/env bash
# Copies JWT_PRIVATE_KEY and AUTH_USERS from an env file into one environment's
# Secrets Manager secrets. Values go through a private temp file: never command-line
# arguments, never Terraform state.
#
#   scripts/put-secrets.sh prod [path/to/.env]      (default: the repository's .env)
#
# Use separate keys and accounts per environment (npm run setup / npm run users -- --reset).
source "$(dirname "$0")/lib.sh"
DIR=$(env_dir "${1:-}")
ENV_FILE="${2:-$ROOT/.env}"
[[ -f "$ENV_FILE" ]] || { echo "No env file at $ENV_FILE" >&2; exit 1; }
cd "$DIR"

value() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2-; }
ARNS=$(terraform output -json secrets_to_set)
arn() { printf '%s' "$ARNS" | python3 -c "import json,sys; print(json.load(sys.stdin)['$1'] or '')"; }

umask 077
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

put() {
  local name="$1" secret_arn="$2" val="$3"
  [[ -n "$secret_arn" ]] || { echo "Skipping $name (login disabled)"; return; }
  [[ -n "$val" ]] || { echo "$name is empty in $ENV_FILE. Run: npm run setup / npm run users" >&2; exit 1; }
  printf '%s' "$val" > "$TMP"
  aws secretsmanager put-secret-value --secret-id "$secret_arn" --secret-string "file://$TMP" >/dev/null
  echo "Set $name"
}

put JWT_PRIVATE_KEY "$(arn jwt_private_key)" "$(value JWT_PRIVATE_KEY)"
put AUTH_USERS "$(arn auth_users)" "$(value AUTH_USERS)"

echo
echo "Check: jwt_public_key in $DIR/terraform.tfvars must equal JWT_PUBLIC_KEY in $ENV_FILE."
echo "The app refuses to start if the private and public keys don't match."
