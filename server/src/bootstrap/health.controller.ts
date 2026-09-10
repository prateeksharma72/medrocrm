import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { TenantDb } from '../shared-kernel/db/tenant-db.js';

/**
 * Liveness and readiness (NFR-03, NFR-08).
 *
 * Deliberately unauthenticated and deliberately outside the tenant scope: the
 * load balancer has no token and belongs to no tenant, and a health check that
 * needed one would report unhealthy for the wrong reason. It is excluded from
 * `TenantContextMiddleware` in `AppModule` for exactly that reason.
 *
 * It reports the database because that is the dependency whose loss makes the
 * process useless while leaving it running — the failure mode a liveness probe
 * exists to catch. Redis is not checked here: a worker with no Redis is broken,
 * but a web node with no Redis can still serve reads, and taking it out of the
 * load balancer would turn a degradation into an outage.
 */
@Controller('health')
export class HealthController {
  /**
   * `@Inject` explicitly, rather than relying on the emitted parameter type.
   *
   * `tsx` compiles with esbuild, which does not implement
   * `emitDecoratorMetadata` — so in development `design:paramtypes` is absent
   * and Nest sees an undefined dependency. Naming the token keeps injection
   * identical under tsx and tsc instead of working only in a built image.
   */
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  @Get()
  async check(): Promise<{
    status: 'ok';
    role: string;
    checks: { database: 'up' };
  }> {
    if (!(await this.db.healthy())) {
      // 503, not a 200 carrying `status: "degraded"`. A load balancer reads the
      // status code, not the body, so a body-only signal would keep routing
      // traffic to a node that cannot serve it.
      throw new ServiceUnavailableException('database unreachable');
    }

    return {
      status: 'ok',
      role: process.env.MEDRO_ROLE ?? 'web',
      checks: { database: 'up' },
    };
  }
}
