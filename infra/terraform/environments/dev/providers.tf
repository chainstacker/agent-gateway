provider "aws" {
  region = var.region

  # Every resource gets these tags (cost allocation, ownership, incident response).
  default_tags {
    tags = {
      Project     = var.project
      Environment = local.environment
      ManagedBy   = "terraform"
      Repository  = var.repository_url
    }
  }
}
