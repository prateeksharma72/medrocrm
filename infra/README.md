# Infrastructure

- `terraform/` — AWS ap-south-1: VPC, RDS PostgreSQL 16 Multi-AZ + read replica,
  ElastiCache Redis, ECS Fargate services (web and worker roles from one image),
  S3 with SSE-KMS, Secrets Manager, CloudFront + WAF.
- `ecs/` — task definitions. `MEDRO_ROLE` is what separates the web service from
  the worker service; the image is identical.
- `github-actions/` — CI (typecheck, lint including module boundaries, tests,
  dependency and container scanning, SBOM) and blue-green deploy with the
  migration step running first as `crm_migrate`.
- `local/` — Docker Compose bootstrap for Postgres (extensions and roles).
