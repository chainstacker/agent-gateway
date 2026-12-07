# Shared helpers: source from the other scripts.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"   # repository root

env_dir() {
  local env="${1:-}"
  [[ "$env" =~ ^[a-z0-9-]+$ ]] || { echo "usage: $(basename "$0") <environment> ..." >&2; exit 1; }
  local dir="$ROOT/infra/terraform/environments/$env"
  [[ -d "$dir" ]] || { echo "No environment '$env' (expected $dir)" >&2; exit 1; }
  echo "$dir"
}
