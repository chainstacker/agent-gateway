#!/usr/bin/env bash
# Builds the image, pushes it to the environment's ECR repository under an immutable
# tag, and rolls it out with Terraform. ECS replaces tasks only after new ones pass
# health checks; a failed rollout rolls back automatically.
#
#   scripts/deploy.sh prod v1.2.0              # extra args go to terraform apply
#   PLATFORM=linux/amd64 scripts/deploy.sh dev v1.2.0
source "$(dirname "$0")/lib.sh"
DIR=$(env_dir "${1:-}")
TAG="${2:?usage: deploy.sh <environment> <image-tag> [terraform args]}"
shift 2
[[ "$TAG" =~ ^[A-Za-z0-9._-]{1,128}$ ]] || { echo "Invalid tag: $TAG" >&2; exit 1; }
PLATFORM="${PLATFORM:-linux/arm64}"
cd "$DIR"

REPO=$(terraform output -raw ecr_repository_url)
REGISTRY="${REPO%%/*}"
REGION=$(echo "$REGISTRY" | cut -d. -f4)

aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY"
docker buildx build --platform "$PLATFORM" --provenance=true --sbom=true -t "$REPO:$TAG" --push "$ROOT"

terraform apply -var image_tag="$TAG" "$@"
echo "Deployed $TAG to $(basename "$DIR"): $(terraform output -raw app_url)"
