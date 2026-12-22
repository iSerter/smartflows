# Builds the Linux image for the SmartFlows Tart sandbox. See ../tart-README.md.
packer {
  required_plugins {
    tart = {
      source  = "github.com/cirruslabs/tart"
      version = ">= 1.21.0"
    }
  }
}

variable "vm_name" {
  type        = string
  description = "The number is the guest protocol version."
  default     = "smartflows-sandbox-1"
}

variable "base_image" {
  type    = string
  default = "ghcr.io/cirruslabs/debian:trixie"
}

variable "disk_size_gb" {
  type    = number
  default = 30
}

source "tart-cli" "smartflows" {
  vm_base_name = var.base_image
  vm_name      = var.vm_name
  cpu_count    = 4
  memory_gb    = 8
  disk_size_gb = var.disk_size_gb
  headless     = true
  disable_vnc  = true
  # The public login of the base image. provision.sh deletes it.
  ssh_username = "admin"
  ssh_password = "admin"
  ssh_timeout  = "180s"
}

build {
  sources = ["source.tart-cli.smartflows"]

  provisioner "shell" {
    inline = ["mkdir -p /tmp/smartflows"]
  }

  provisioner "file" {
    sources = [
      "${path.root}/../install-toolchain.sh",
      "${path.root}/../bin",
      "${path.root}/provision.sh",
      "${path.root}/session-start.sh",
    ]
    destination = "/tmp/smartflows/"
  }

  provisioner "shell" {
    inline = ["sudo sh /tmp/smartflows/provision.sh --disposable-vm"]
    # The login is gone afterwards, so Packer cannot remove its own script.
    skip_clean = true
  }
}
