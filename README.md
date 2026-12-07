# Fanout

Write a post once and publish it to Facebook, Instagram, LinkedIn, X, TikTok and YouTube, now or on a schedule. Open source, self-hostable, built on Next.js and Supabase.

Fanout is an independent project. It is not affiliated with, and shares no code with, Postiz, Buffer or any other scheduler.

> **Status: 0.1, pre-release.** The code builds, and 87 automated tests cover the content rules, token encryption, the request each platform integration sends, and the database security model. The platform integrations have **not** yet been exercised against the live APIs, because that needs your own developer apps. Follow the staging checklist in [docs/deployment.md](docs/deployment.md) before trusting it with real accounts.

## What it does

- **Composer** with live per-platform checks (character limits counted the way each platform counts, media rules, required fields), per-channel text versions, image alt text and media ordering.
- **Calendar** of scheduled, published and failed posts, plus queue, drafts and needs-attention lists.
- **Six platforms**: Facebook Pages, Instagram professional accounts, LinkedIn profiles and company pages, X, TikTok and YouTube.
- **Reliable publishing**: work is claimed atomically in Postgres, transient failures retry with backoff, and a call whose outcome is unknown is reported instead of retried, so a network blip does not double-post.
- **Workspaces, roles and invites**: owner, admin, editor and viewer, enforced by row level security in the database.
- **REST API and API keys** for n8n, Make, Zapier or scripts. See [docs/api.md](docs/api.md).
- **Tokens encrypted at rest** (AES-256-GCM) in a table the browser can never read.

## Three ways to run it

One codebase. Set `APP_MODE`.

| Mode | For | Signup | Workspaces |
| --- | --- | --- | --- |
| `selfhost` (default) | One team running its own copy | First account, then invite only | Exactly one |
| `agency` | An agency managing many client brands | First account, then invite only | One per client, created by the instance admin |
| `saas` | A hosted product with public signup | Open | Each customer creates their own |

The data model is the same in all three, so you can change mode later without a migration. Billing is not included in `saas` mode.

## Run it locally

Requirements: Node 20.9 or newer and a Supabase project (the free plan is fine).

```bash
git clone https://github.com/BryanCamiling/fanout.git && cd fanout
npm install
cp .env.example .env.local
```

1. In Supabase, run the files in `supabase/migrations/` in name order (SQL editor, or `supabase db push`).
2. Fill in `.env.local`: the three Supabase values, `APP_URL=http://localhost:3000`, and generated values for `TOKEN_ENCRYPTION_KEY` and `CRON_SECRET`.
3. Start it:

```bash
npm run dev
```

4. Open http://localhost:3000/signup. The first account becomes the instance admin.
5. Add at least one platform's credentials ([docs/providers.md](docs/providers.md)) and connect a channel. Most platforms need an HTTPS redirect URL, so use a tunnel or a staging deploy for that step.

Scheduled posts go out when something calls the publish endpoint. Locally:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/publish
```

"Publish now" does not need the scheduler unless a platform is still processing a video.

## Deploy

See [docs/deployment.md](docs/deployment.md) for the staging-first path, scheduler options (Supabase `pg_cron`, Vercel Cron or n8n) and a production checklist.

## How it works

```
Browser ── Next.js (App Router, server actions) ── Supabase (Auth, Postgres + RLS, Storage)
                     │
   /api/cron/publish ┤  claim due targets ─► refresh token ─► platform API ─► record result
   /api/oauth/*      ┤  connect accounts, store encrypted tokens
   /api/v1/*         ┘  REST API (API keys)
```

- A **post** has one **target** per channel. Each target has its own status, attempts and error, so one platform failing never blocks the others.
- `claim_due_targets()` hands out work with `FOR UPDATE SKIP LOCKED`. Any number of publisher runs can overlap.
- Platforms that process media asynchronously (Instagram reels, X and LinkedIn video, TikTok) return "in progress" with a small saved state. The next run picks up where it left off rather than uploading again.
- Media lives in a private bucket. Platforms receive short-lived signed URLs, and large files are read in ranges so a video is never held in memory whole.

```
src/
  app/                    pages, server actions and API routes
  components/             composer, calendar, small UI pieces
  lib/
    providers/rules.ts    per-platform content rules (shared by browser and server)
    providers/server/     one file per platform: OAuth, refresh, publish
    publisher.ts          the scheduler run
    posts.ts              create/update a post and its targets
    mode.ts               the three deployment modes
supabase/migrations/      schema, RLS policies, publisher functions
tests/                    unit, scripted-API and database tests
```

## Development

```bash
npm run typecheck
npm test          # includes the migration, run in an in-process Postgres
npm run build
```

Adding a platform means one file in `src/lib/providers/server/` that implements `ServerProvider`, an entry in `rules.ts`, and a value in the `provider` enum.

## Known gaps

- Not yet tested against live platform APIs (see Status).
- No analytics, comments inbox or first-comment support.
- No TikTok photo posts, no X threads, no alt text on X.
- Invites are copy-and-send links. The app does not send email.
- Removing media from a post does not delete the file from storage.
- The calendar loads the 400 most recently updated posts.

## Security

Report vulnerabilities privately to the maintainers rather than in a public issue. The secret Supabase key and `TOKEN_ENCRYPTION_KEY` must only ever exist in server environment settings.

## License

[MIT](LICENSE)
