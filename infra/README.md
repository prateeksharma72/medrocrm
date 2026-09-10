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

## Local host ports

`docker-compose.yml` publishes Postgres and Redis through `MEDRO_PG_PORT` and
`MEDRO_REDIS_PORT`, defaulting to `5432` and `6379`. Set them in your `.env`
when the machine already runs one of those natively:

```bash
MEDRO_PG_PORT=55432
MEDRO_REDIS_PORT=56379
```

**Why this exists.** A natively installed PostgreSQL binds `0.0.0.0:5432` and
takes the port first. Docker still reports the port as published and the
container stays healthy, so nothing appears wrong — but connections from the
host reach the native server instead of ours, and it has no `crm_app`,
`crm_migrate` or `crm_relay`. The failure surfaces as:

```
password authentication failed for user "crm_migrate"
```

which reads like bad credentials and is not. Before changing any password,
check what owns the port:

```powershell
Get-NetTCPConnection -LocalPort 5432 -State Listen    # Windows
```
```bash
lsof -iTCP:5432 -sTCP:LISTEN                          # macOS / Linux
```

If the owning process is anything other than Docker, move the container's host
port and update the URLs in `.env` to match. Do not stop at "the roles must be
wrong" — the roles are fine; the connection is going somewhere else.
