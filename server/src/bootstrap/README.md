# Composition root

`main.ts` boots one process. `MEDRO_ROLE` decides what it does:

| Role     | Runs                                                                  |
|----------|-----------------------------------------------------------------------|
| `web`    | HTTP listener on `/api/v1`, OpenAPI document, SSE channel             |
| `worker` | BullMQ consumers, outbox relay, sync workers, scheduler (TAD 2.10)    |

Same image, same code, different role — this is the ADR-01 single deployable.

This directory is the only place allowed to import every module's public
barrel; feature code never reaches across modules to wire itself.
