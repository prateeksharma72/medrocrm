import { Injectable, type ArgumentMetadata, type PipeTransform } from '@nestjs/common';
import { ValidationError } from '../errors/problem.js';
import { isUuid } from '../ids/uuidv7.js';

/**
 * Route parameters named `id` or `…Id` must be UUIDs (NFR-04).
 *
 * Every id in the system is a UUID (ADR-04), and every one reaches Postgres as
 * a bind parameter against a uuid column. Unchecked, `/quotes/abc` fails inside
 * the driver with `invalid input syntax for type uuid` — a 500, and a 500 on
 * attacker-chosen input is both noise in the alerting and an oracle. Checked
 * here it is a 400 with the field named.
 *
 * Global, so a new route is covered without anyone remembering to add a pipe.
 */
@Injectable()
export class UuidParamPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'param' || !metadata.data) return value;
    const name = metadata.data;
    if (name !== 'id' && !name.endsWith('Id')) return value;

    if (typeof value !== 'string' || !isUuid(value)) {
      throw new ValidationError([
        { field: name, code: 'invalid_uuid', detail: `${name} must be a UUID.` },
      ]);
    }
    return value;
  }
}
