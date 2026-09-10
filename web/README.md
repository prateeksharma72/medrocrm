# Medro CRM web

React 18 + Vite SPA and PWA (FR-15.1). Empty scaffold — no screens yet.

Structure when it lands (TAD 4.5):

```
src/app/        shell, routes (TanStack Router)
src/features/<lead|deal|account|...>/   api, hooks, components, pages
src/shared/     utils, hooks
```

Consumes `@medro/design-system` for every visual, `@medro/api-client` for every
request, and `@medro/shared` for the Zod schemas the server validates with.
