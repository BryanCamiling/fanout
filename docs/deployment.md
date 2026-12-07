# Deployment: staging first, then production

Nothing in this repository deploys itself. The path below sets up a staging copy, proves it with real accounts, and only then repeats the steps for production.

## 1. Staging

**Supabase**

1. Create a project for staging (a separate project from production, not a shared one).
2. Apply the files in `supabase/migrations/` in name order, with `supabase db push` or by pasting them into the SQL editor. They create the tables, row level security policies, publisher functions and a private `media` storage bucket.
3. Copy the project URL, the publishable key and the secret key.
4. Auth settings: set the Site URL to the staging app URL. For `selfhost` and `agency` modes you can turn off "Allow new users to sign up", because Fanout creates accounts for the first user and for invited users itself. For `saas` mode leave signups on, add `<APP_URL>/auth/confirm` to the redirect URLs, and configure SMTP so confirmation emails are delivered.

**App (Vercel or any Node host)**

1. Import the repository. Framework preset: Next.js.
2. Set the environment variables from `.env.example`. Generate a fresh `TOKEN_ENCRYPTION_KEY`. Set `APP_URL` to the staging URL and choose `APP_MODE`.
3. Deploy, open `/signup`, and create the first account. It becomes the instance admin.

**Scheduler**

The publisher runs when something calls `GET` or `POST /api/cron/publish` with `Authorization: Bearer <secret>`. Call it once a minute. Pick one:

- Supabase `pg_cron` + `pg_net`: run `supabase/cron.sql.example`. Free, and nothing to copy: the job sends a secret stored in the database, and the app checks it against the same row.
- Vercel Cron: set `CRON_SECRET` and add a `crons` entry for `/api/cron/publish` in `vercel.json`. Vercel sends the header for you. Per-minute schedules need a paid plan.
- n8n or any other scheduler: set `CRON_SECRET` and send it in the header.

Overlapping calls are safe. Each run claims work atomically in Postgres, so two runs never publish the same target.

**Platforms**

Create a developer app per platform and register the staging redirect URLs. See `docs/providers.md`. Start with one platform and a test account.

## 2. Staging checklist

Run through this with throwaway or test accounts before production exists.

- [ ] Sign up as the first user, create a workspace, invite a second user and accept the invite.
- [ ] Connect one channel per platform you plan to use.
- [ ] Publish now: text only, one image, several images, one video. Confirm each appears on the platform and the post page links to it.
- [ ] Schedule a post two minutes out and confirm the scheduler publishes it.
- [ ] Force a failure (disconnect a channel after scheduling) and confirm the post shows a clear error and Retry works after reconnecting.
- [ ] Create an API key and create a post through `POST /api/v1/posts`.
- [ ] As a viewer, confirm you cannot compose, connect channels or see API keys.
- [ ] Sign in as a user from another workspace and confirm nothing from the first workspace is reachable.

## 3. Production

Repeat step 1 with a new Supabase project, new secrets and the production URL. Use separate platform apps (or at least separate redirect URLs) so a staging mistake cannot post to real audiences.

Before opening it to anyone:

- [ ] `TOKEN_ENCRYPTION_KEY` is stored somewhere you can recover it. Losing it means every channel must be reconnected.
- [ ] The Supabase secret key (and `CRON_SECRET`, if you set one) exist only in the host's environment settings.
- [ ] Platform apps have the review status your use needs (see the table in `docs/providers.md`).
- [ ] Supabase backups are on.

## Limits worth knowing

- Uploads are capped at 50 MB per file by default, which is the Supabase free plan's limit. Raise `NEXT_PUBLIC_MAX_UPLOAD_MB` together with the bucket limit on a paid plan.
- Video uploads to LinkedIn, X, TikTok and YouTube stream through the server in chunks inside one function run (the publish route asks the host for up to 300 seconds). Very large videos may not finish in time. Facebook and Instagram fetch the file themselves and are not affected.
- The app sends no email of its own. Invites are links you copy and send.
