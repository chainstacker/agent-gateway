#!/usr/bin/env bash
# First-time setup of one environment: initialise the backend, then create the image
# registry and the secret containers so you can push an image and set secrets
# before the service exists.
#
#   scripts/bootstrap.sh prod
source "$(dirname "$0")/lib.sh"
DIR=$(env_dir "${1:-}")
cd "$DIR"

[[ -f backend.hcl ]] || { echo "Create $DIR/backend.hcl from backend.hcl.example first." >&2; exit 1; }
[[ -f terraform.tfvars ]] || { echo "Create $DIR/terraform.tfvars from terraform.tfvars.example first." >&2; exit 1; }

terraform init -backend-config=backend.hcl
terraform apply -var image_tag=bootstrap \
  -target=module.ecr \
  -target=module.secrets.aws_secretsmanager_secret_version.jwt_private_key \
  -target=module.secrets.aws_secretsmanager_secret_version.auth_users

echo
echo "Next: scripts/put-secrets.sh $1, then scripts/deploy.sh $1 <tag>"
