import 'reflect-metadata';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z, ZodEffects, ZodObject, type ZodTypeAny } from 'zod';
import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from '@asteasolutions/zod-to-openapi';

/**
 * Generates `packages/api-client/openapi.json` (TAD 2.9, NFR-11).
 *
 * Two sources, merged, because each knows half the story:
 *
 *   **@nestjs/swagger** walks the running application, so every route that is
 *   actually mounted is in the document — including ones nobody remembered to
 *   annotate. A route missing here is a route missing from the app.
 *
 *   **zod-to-openapi** turns the Zod schema each handler parses into the
 *   request body and query parameters. The schema is found where it is used —
 *   `somethingSchema.parse(body)` in the controller — and imported from where
 *   it is defined, so the document describes the validation that runs, not a
 *   parallel set of decorators that could drift from it.
 *
 * Fails if a handler parses a schema this script cannot resolve: a silently
 * incomplete document would type the client wrongly, which is worse than none.
 *
 * Run with the same environment as the web tier (it boots the app, without
 * listening): `pnpm api:generate`.
 */
extendZodWithOpenApi(z);

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '../src');
const OUT = resolve(here, '../../packages/api-client/openapi.json');
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

async function main(): Promise<void> {
  const { DocumentBuilder, SwaggerModule } = await import('@nestjs/swagger');
  const { API_PREFIX, createWebApp } = await import('../src/bootstrap/web.js');

  const app = await createWebApp();
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Medro CRM API')
      .setDescription('Lead-to-revenue platform for Medro IT Services and MedroWorks HRMS. Errors are RFC 9457 problem+json.')
      .setVersion('1.0.0')
      .setOpenAPIVersion('3.1.0')
      .addBearerAuth()
      .build(),
  );

  const registry = new OpenAPIRegistry();
  const unresolved: string[] = [];
  let bodies = 0;
  let queries = 0;

  for (const file of controllerFiles(SRC)) {
    const text = readFileSync(file, 'utf8');
    const prefix = text.match(/@Controller\((?:'([^']*)')?\)/)?.[1] ?? '';

    for (const segment of text.split(/(?=@(?:Get|Post|Put|Patch|Delete)\()/).slice(1)) {
      const route = segment.match(/^@(Get|Post|Put|Patch|Delete)\((?:'([^']*)')?\)/);
      if (!route) continue;
      const method = route[1]!.toLowerCase() as Method;
      const path = toOpenApiPath(`/${API_PREFIX}/${[prefix, route[2] ?? ''].filter(Boolean).join('/')}`);

      let body: ZodTypeAny | undefined;
      let query: ZodObject<z.ZodRawShape> | undefined;
      for (const use of segment.matchAll(/(\w+)\.parse\((body|query)\b/g)) {
        const schema = await resolveSchema(file, text, use[1]!);
        if (!schema) {
          unresolved.push(`${method.toUpperCase()} ${path}: cannot resolve ${use[1]}`);
          continue;
        }
        if (use[2] === 'body') {
          body = schema;
          bodies += 1;
        } else {
          query = unwrapObject(schema);
          if (!query) unresolved.push(`${method.toUpperCase()} ${path}: ${use[1]} is not an object schema`);
          else queries += 1;
        }
      }

      if (body || query) {
        registry.registerPath({
          method,
          path,
          request: {
            ...(body ? { body: { content: { 'application/json': { schema: body } } } } : {}),
            ...(query ? { query } : {}),
          },
          responses: { 200: { description: 'Success' } },
        });
      }
    }
  }

  const fromZod = new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'zod', version: '1' },
  });

  for (const [path, operations] of Object.entries(fromZod.paths ?? {})) {
    for (const [method, operation] of Object.entries(operations as Record<string, Record<string, unknown>>)) {
      const target = (document.paths[path] as Record<string, Record<string, unknown>> | undefined)?.[method];
      if (!target) {
        unresolved.push(`${method.toUpperCase()} ${path}: parsed in a controller but not mounted`);
        continue;
      }
      if (operation.requestBody) target.requestBody = operation.requestBody;
      if (operation.parameters) {
        const pathParams = ((target.parameters as Array<{ in: string }> | undefined) ?? []).filter((p) => p.in === 'path');
        target.parameters = [...pathParams, ...(operation.parameters as unknown[])];
      }
    }
  }

  // Swagger invents a parameter called "query" for `@Query() query`; the Zod
  // parameters above replace it, and a route without a query schema has none.
  //
  // Path parameters are derived from the template instead of trusted from
  // Swagger: it infers them from `design:paramtypes`, which the esbuild-based
  // toolchain does not emit, so it silently drops them. Every `{name}` in a
  // path is a required string, and an `id`/`…Id` is a UUID — exactly what the
  // global UuidParamPipe enforces.
  for (const [path, operations] of Object.entries(document.paths)) {
    const names = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!);
    for (const operation of Object.values(operations as Record<string, { parameters?: Array<{ in: string; name: string }> }>)) {
      if (!operation || typeof operation !== 'object') continue;
      const kept = (operation.parameters ?? []).filter(
        (p) => !(p.in === 'query' && p.name === 'query') && p.in !== 'path',
      );
      const pathParams = names.map((name) => ({
        name,
        in: 'path',
        required: true,
        schema: name === 'id' || name.endsWith('Id') ? { type: 'string', format: 'uuid' } : { type: 'string' },
      }));
      operation.parameters = [...pathParams, ...kept];
    }
  }

  await app.close();

  if (unresolved.length > 0) {
    console.error(`OpenAPI generation failed:\n  ${unresolved.join('\n  ')}`);
    process.exit(1);
  }

  writeFileSync(OUT, `${JSON.stringify(document, null, 2)}\n`);
  const operations = Object.values(document.paths).reduce((n, ops) => n + Object.keys(ops as object).length, 0);
  console.log(`openapi.json: ${Object.keys(document.paths).length} paths, ${operations} operations, ${bodies} request bodies and ${queries} query schemas from Zod`);
  process.exit(0);
}

function controllerFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...controllerFiles(full));
    else if (entry.endsWith('.controller.ts')) files.push(full);
  }
  return files.sort();
}

function toOpenApiPath(path: string): string {
  return path.replace(/\/+$/, '').replace(/:(\w+)/g, '{$1}');
}

async function resolveSchema(file: string, text: string, identifier: string): Promise<ZodTypeAny | undefined> {
  for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
    const names = match[1]!.split(',').map((name) => name.trim().replace(/^type\s+/, ''));
    const hit = names.find((name) => name === identifier || name.endsWith(` as ${identifier}`));
    if (!hit) continue;
    const exported = hit.includes(' as ') ? hit.split(' as ')[0]!.trim() : identifier;
    const specifier = match[2]!;
    const module = specifier.startsWith('.')
      ? await import(pathToFileURL(resolve(dirname(file), specifier.replace(/\.js$/, '.ts'))).href)
      : await import(specifier);
    return module[exported] as ZodTypeAny | undefined;
  }
  if (new RegExp(`export const ${identifier}\\b`).test(text)) {
    const module = await import(pathToFileURL(file).href);
    return module[identifier] as ZodTypeAny | undefined;
  }
  return undefined;
}

function unwrapObject(schema: ZodTypeAny): ZodObject<z.ZodRawShape> | undefined {
  let current: ZodTypeAny = schema;
  while (current instanceof ZodEffects) current = current.innerType();
  return current instanceof ZodObject ? (current as ZodObject<z.ZodRawShape>) : undefined;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
