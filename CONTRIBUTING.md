# Contributing

Thanks for helping. A few things keep changes easy to review.

- Run `npm run typecheck`, `npm test` and `npm run build` before opening a pull request. CI runs the same three.
- Database changes go in a new file under `supabase/migrations/`. Never edit a migration that has shipped. `tests/schema.test.ts` runs every migration in an in-process Postgres, so add a test for any new policy or function.
- A new platform is one file in `src/lib/providers/server/` implementing `ServerProvider`, plus its rules in `src/lib/providers/rules.ts` and a value in the `provider` enum. Add scripted-response tests in `tests/providers.test.ts`, and say in the pull request whether you also ran it against the live API.
- Anything that creates public content must pass `idempotent: false` to `request()`, so an unknown outcome is reported rather than retried.
- Never log tokens, and never read `channel_secrets` outside server code.
