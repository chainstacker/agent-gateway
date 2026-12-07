variable "name" {
  description = "Repository name."
  type        = string
}

variable "kms_key_arn" {
  type = string
}

variable "keep_tagged_images" {
  type    = number
  default = 30
}
