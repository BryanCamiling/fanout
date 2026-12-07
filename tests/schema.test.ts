// Runs the real migration in an in-process Postgres (PGlite) and checks the
// things that matter most: tenant isolation through RLS, who can touch
// secrets, and the publisher's claim / rollup functions.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const db = new PGlite();

const ids = {
  alice: "00000000-0000-4000-8000-00000000000a", // owner of acme
  bob: "00000000-0000-4000-8000-00000000000b", // owner of globex
  vera: "00000000-0000-4000-8000-00000000000c", // viewer in acme
  acme: "10000000-0000-4000-8000-000000000001",
  globex: "10000000-0000-4000-8000-000000000002",
  acmeX: "20000000-0000-4000-8000-000000000001",
  acmeLinkedIn: "20000000-0000-4000-8000-000000000002",
  globexX: "20000000-0000-4000-8000-000000000003",
};

/** Runs statements the way PostgREST would for a signed-in user, then rolls back. */
async function asUser<T>(userId: string | null, run: (tx: Transaction) => Promise<T>): Promise<T> {
  let result: T;
  let failure: unknown;
  await db
    .transaction(async (tx) => {
      await tx.exec(`set local role ${userId ? "authenticated" : "anon"}`);
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId ?? ""]);
      try {
        result = await run(tx);
      } catch (error) {
        failure = error;
      }
      await tx.rollback();
    })
    .catch((error) => {
      failure ??= error;
    });
  if (failure) throw failure;
  return result!;
}

async function asService<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.exec("set local role service_role");
    return run(tx);
  }) as Promise<T>;
}

async function scheduledPost(workspace: string, channels: string[], when = "now() - interval '1 minute'"): Promise<string> {
  const post = await db.query<{ id: string }>(
    `insert into public.posts (workspace_id, content, status, scheduled_at) values ($1, 'hello', 'scheduled', ${when}) returning id`,
    [workspace],
  );
  const postId = post.rows[0]!.id;
  for (const channel of channels) {
    await db.query("insert into public.post_targets (post_id, workspace_id, channel_id) values ($1, $2, $3)", [
      postId,
      workspace,
      channel,
    ]);
  }
  return postId;
}

const statusOf = async (postId: string) =>
  (await db.query<{ status: string }>("select status from public.posts where id = $1", [postId])).rows[0]!.status;

beforeAll(async () => {
  await db.exec(readFileSync(join(root, "tests/helpers/supabase-stubs.sql"), "utf8"));
  const migrations = join(root, "supabase/migrations");
  for (const file of readdirSync(migrations).sort()) {
    await db.exec(readFileSync(join(migrations, file), "utf8"));
  }

  await db.exec(`
    insert into auth.users (id, email, raw_user_meta_data) values
      ('${ids.alice}', 'alice@acme.test', '{"full_name": "Alice"}'),
      ('${ids.bob}', 'bob@globex.test', '{}'),
      ('${ids.vera}', 'vera@acme.test', '{}');
    insert into public.workspaces (id, name, slug) values
      ('${ids.acme}', 'Acme', 'acme'), ('${ids.globex}', 'Globex', 'globex');
    insert into public.workspace_members (workspace_id, user_id, role) values
      ('${ids.acme}', '${ids.alice}', 'owner'),
      ('${ids.acme}', '${ids.vera}', 'viewer'),
      ('${ids.globex}', '${ids.bob}', 'owner');
    insert into public.channels (id, workspace_id, provider, external_id, name) values
      ('${ids.acmeX}', '${ids.acme}', 'x', '1', 'Acme on X'),
      ('${ids.acmeLinkedIn}', '${ids.acme}', 'linkedin', 'urn:li:person:1', 'Acme on LinkedIn'),
      ('${ids.globexX}', '${ids.globex}', 'x', '2', 'Globex on X');
    insert into public.channel_secrets (channel_id, access_token_enc) values
      ('${ids.acmeX}', 'v1.sealed'), ('${ids.globexX}', 'v1.sealed');
    insert into public.api_keys (workspace_id, name, key_prefix, key_hash) values
      ('${ids.acme}', 'n8n', 'fo_abc', 'hash-acme');
    insert into public.posts (workspace_id, content) values
      ('${ids.acme}', 'acme draft'), ('${ids.globex}', 'globex draft');
  `);
});

describe("profiles", () => {
  it("makes only the first user the instance admin and copies the name", async () => {
    const { rows } = await db.query<{ email: string; full_name: string | null; is_instance_admin: boolean }>(
      "select email, full_name, is_instance_admin from public.profiles order by email",
    );
    expect(rows).toEqual([
      { email: "alice@acme.test", full_name: "Alice", is_instance_admin: true },
      { email: "bob@globex.test", full_name: null, is_instance_admin: false },
      { email: "vera@acme.test", full_name: null, is_instance_admin: false },
    ]);
  });

  it("shows teammates but not strangers, and blocks self-promotion", async () => {
    const visible = await asUser(ids.alice, async (tx) => (await tx.query<{ email: string }>("select email from public.profiles order by email")).rows);
    expect(visible.map((row) => row.email)).toEqual(["alice@acme.test", "vera@acme.test"]);
    await expect(
      asUser(ids.bob, (tx) => tx.query("update public.profiles set is_instance_admin = true where id = $1", [ids.bob])),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("tenant isolation", () => {
  it("only returns rows from the caller's workspaces", async () => {
    const seen = await asUser(ids.alice, async (tx) => ({
      workspaces: (await tx.query<{ slug: string }>("select slug from public.workspaces")).rows.map((r) => r.slug),
      posts: (await tx.query<{ content: string }>("select content from public.posts")).rows.map((r) => r.content),
      channels: (await tx.query<{ name: string }>("select name from public.channels order by name")).rows.map((r) => r.name),
      members: (await tx.query("select 1 from public.workspace_members")).rows.length,
    }));
    expect(seen).toEqual({
      workspaces: ["acme"],
      posts: ["acme draft"],
      channels: ["Acme on LinkedIn", "Acme on X"],
      members: 2,
    });
  });

  it("returns nothing to signed-out visitors", async () => {
    await expect(asUser(null, (tx) => tx.query("select * from public.posts"))).rejects.toThrow(/permission denied/);
    await expect(asUser(null, (tx) => tx.query("select * from public.workspaces"))).rejects.toThrow(/permission denied/);
  });

  it("lets editors write in their own workspace only", async () => {
    const inserted = await asUser(ids.alice, (tx) =>
      tx.query("insert into public.posts (workspace_id, content) values ($1, 'mine') returning id", [ids.acme]),
    );
    expect(inserted.rows).toHaveLength(1);
    await expect(
      asUser(ids.alice, (tx) => tx.query("insert into public.posts (workspace_id, content) values ($1, 'theirs')", [ids.globex])),
    ).rejects.toThrow(/row-level security/);
    const hijacked = await asUser(ids.alice, (tx) => tx.query("update public.posts set content = 'x' where workspace_id = $1", [ids.globex]));
    expect(hijacked.affectedRows).toBe(0);
    const deleted = await asUser(ids.alice, (tx) => tx.query("delete from public.posts where workspace_id = $1", [ids.globex]));
    expect(deleted.affectedRows).toBe(0);
  });

  it("keeps viewers read-only", async () => {
    const read = await asUser(ids.vera, (tx) => tx.query("select 1 from public.posts"));
    expect(read.rows).toHaveLength(1);
    await expect(
      asUser(ids.vera, (tx) => tx.query("insert into public.posts (workspace_id, content) values ($1, 'nope')", [ids.acme])),
    ).rejects.toThrow(/row-level security/);
  });

  it("stops members from granting themselves access or creating workspaces", async () => {
    await expect(
      asUser(ids.bob, (tx) =>
        tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')", [ids.acme, ids.bob]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(ids.vera, (tx) => tx.query("update public.workspace_members set role = 'owner' where user_id = $1", [ids.vera])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(ids.bob, (tx) => tx.query("insert into public.workspaces (name, slug) values ('Sneaky', 'sneaky')")),
    ).rejects.toThrow(/permission denied/);
  });

  it("refuses a target that pairs a post with another workspace's channel", async () => {
    const post = await db.query<{ id: string }>("select id from public.posts where content = 'acme draft'");
    await expect(
      db.query("insert into public.post_targets (post_id, workspace_id, channel_id) values ($1, $2, $3)", [
        post.rows[0]!.id,
        ids.acme,
        ids.globexX,
      ]),
    ).rejects.toThrow(/foreign key/);
  });
});

describe("secrets", () => {
  it("never exposes OAuth tokens to app users, even workspace owners", async () => {
    await expect(asUser(ids.alice, (tx) => tx.query("select * from public.channel_secrets"))).rejects.toThrow(/permission denied/);
    await expect(
      asUser(ids.alice, (tx) => tx.query("update public.channels set status = 'active' where id = $1", [ids.acmeX])),
    ).rejects.toThrow(/permission denied/);
  });

  it("hides API key hashes and limits the key list to admins", async () => {
    await expect(asUser(ids.alice, (tx) => tx.query("select key_hash from public.api_keys"))).rejects.toThrow(/permission denied/);
    const forOwner = await asUser(ids.alice, (tx) => tx.query("select id, name, key_prefix from public.api_keys"));
    expect(forOwner.rows).toHaveLength(1);
    const forViewer = await asUser(ids.vera, (tx) => tx.query("select id, name from public.api_keys"));
    expect(forViewer.rows).toHaveLength(0);
  });

  it("keeps the publisher functions away from app users", async () => {
    await expect(asUser(ids.alice, (tx) => tx.query("select * from public.claim_due_targets(5)"))).rejects.toThrow(/permission denied/);
    await expect(asUser(ids.alice, (tx) => tx.query("select public.fail_stale_targets()"))).rejects.toThrow(/permission denied/);
  });

  it("keeps the RLS helper functions away from signed-out visitors", async () => {
    await expect(asUser(null, (tx) => tx.query("select public.is_member($1)", [ids.acme]))).rejects.toThrow(/permission denied/);
    await expect(asUser(null, (tx) => tx.query("select public.shares_workspace($1)", [ids.alice]))).rejects.toThrow(/permission denied/);
    const member = await asUser(ids.alice, (tx) => tx.query<{ ok: boolean }>("select public.is_member($1) as ok", [ids.acme]));
    expect(member.rows[0]!.ok).toBe(true);
    const outsider = await asUser(ids.bob, (tx) => tx.query<{ ok: boolean }>("select public.is_member($1) as ok", [ids.acme]));
    expect(outsider.rows[0]!.ok).toBe(false);
  });

  it("still creates profiles after trigger functions are locked down", async () => {
    await expect(asUser(ids.alice, (tx) => tx.query("select public.handle_new_user()"))).rejects.toThrow();
    const count = await db.query<{ n: number }>("select count(*)::int as n from public.profiles");
    expect(count.rows[0]!.n).toBe(3);
  });

  it("keeps instance secrets readable by the service role only", async () => {
    await db.query("insert into public.instance_secrets (key, value) values ('cron_secret', 'abc') on conflict (key) do nothing");
    await expect(asUser(ids.alice, (tx) => tx.query("select * from public.instance_secrets"))).rejects.toThrow(/permission denied/);
    await expect(asUser(null, (tx) => tx.query("select * from public.instance_secrets"))).rejects.toThrow(/permission denied/);
    const forService = await asService((tx) => tx.query("select value from public.instance_secrets where key = 'cron_secret'"));
    expect(forService.rows).toHaveLength(1);
  });

  it("lets the service role read secrets and claim work", async () => {
    const secrets = await asService((tx) => tx.query("select channel_id from public.channel_secrets"));
    expect(secrets.rows).toHaveLength(2);
  });
});

describe("storage policies", () => {
  it("scopes media objects to the workspace folder", async () => {
    const own = await asUser(ids.alice, (tx) =>
      tx.query("insert into storage.objects (bucket_id, name) values ('media', $1) returning id", [`${ids.acme}/a.jpg`]),
    );
    expect(own.rows).toHaveLength(1);
    await expect(
      asUser(ids.alice, (tx) => tx.query("insert into storage.objects (bucket_id, name) values ('media', $1)", [`${ids.globex}/a.jpg`])),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asUser(ids.alice, (tx) => tx.query("insert into storage.objects (bucket_id, name) values ('media', 'not-a-uuid/a.jpg')")),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asUser(ids.vera, (tx) => tx.query("insert into storage.objects (bucket_id, name) values ('media', $1)", [`${ids.acme}/b.jpg`])),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("publisher functions", () => {
  it("claims each due target exactly once and moves the post to publishing", async () => {
    const postId = await scheduledPost(ids.acme, [ids.acmeX, ids.acmeLinkedIn]);
    const future = await scheduledPost(ids.acme, [ids.acmeX], "now() + interval '1 day'");

    const first = await asService((tx) => tx.query<{ id: string; status: string; attempts: number }>("select * from public.claim_due_targets(1, $1)", [postId]));
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]).toMatchObject({ status: "publishing", attempts: 1 });
    expect(await statusOf(postId)).toBe("publishing");

    const second = await asService((tx) => tx.query<{ id: string }>("select * from public.claim_due_targets(5, $1)", [postId]));
    expect(second.rows).toHaveLength(1);
    expect(second.rows[0]!.id).not.toBe(first.rows[0]!.id);

    const third = await asService((tx) => tx.query("select * from public.claim_due_targets(5, $1)", [postId]));
    expect(third.rows).toHaveLength(0);

    const notYet = await asService((tx) => tx.query("select * from public.claim_due_targets(5, $1)", [future]));
    expect(notYet.rows).toHaveLength(0);
    expect(await statusOf(future)).toBe("scheduled");
  });

  it("skips drafts and targets that are backing off", async () => {
    const postId = await scheduledPost(ids.acme, [ids.acmeX]);
    await db.query("update public.post_targets set next_attempt_at = now() + interval '5 minutes' where post_id = $1", [postId]);
    expect((await asService((tx) => tx.query("select * from public.claim_due_targets(5, $1)", [postId]))).rows).toHaveLength(0);

    await db.query("update public.post_targets set next_attempt_at = now() - interval '1 second' where post_id = $1", [postId]);
    await db.query("update public.posts set status = 'draft' where id = $1", [postId]);
    expect((await asService((tx) => tx.query("select * from public.claim_due_targets(5, $1)", [postId]))).rows).toHaveLength(0);
  });

  it("never returns an already-claimed target to a later run", async () => {
    const postId = await scheduledPost(ids.acme, [ids.acmeX]);
    // Unscoped claims drain everything due. Across all of them, this target appears once.
    const runs = [
      await asService((tx) => tx.query<{ post_id: string }>("select * from public.claim_due_targets(50)")),
      await asService((tx) => tx.query<{ post_id: string }>("select * from public.claim_due_targets(50)")),
    ];
    expect(runs.flatMap((run) => run.rows).filter((row) => row.post_id === postId)).toHaveLength(1);
  });

  it("rolls target results up into the post status", async () => {
    const rollup = async (postId: string) =>
      (await asService((tx) => tx.query<{ refresh_post_status: string }>("select public.refresh_post_status($1)", [postId]))).rows[0]!
        .refresh_post_status;
    const setTargets = (postId: string, channel: string, status: string) =>
      db.query("update public.post_targets set status = $3, attempts = 1 where post_id = $1 and channel_id = $2", [postId, channel, status]);

    const postId = await scheduledPost(ids.acme, [ids.acmeX, ids.acmeLinkedIn]);
    expect(await rollup(postId)).toBe("scheduled");

    await setTargets(postId, ids.acmeX, "published");
    expect(await rollup(postId)).toBe("publishing");

    await setTargets(postId, ids.acmeLinkedIn, "failed");
    expect(await rollup(postId)).toBe("partial");

    await setTargets(postId, ids.acmeLinkedIn, "published");
    expect(await rollup(postId)).toBe("published");

    await setTargets(postId, ids.acmeX, "failed");
    await setTargets(postId, ids.acmeLinkedIn, "failed");
    expect(await rollup(postId)).toBe("failed");
    expect(await statusOf(postId)).toBe("failed");
  });

  it("fails targets stuck in publishing instead of retrying them", async () => {
    const postId = await scheduledPost(ids.acme, [ids.acmeX]);
    await asService((tx) => tx.query("select * from public.claim_due_targets(5, $1)", [postId]));
    expect((await asService((tx) => tx.query<{ n: number }>("select public.fail_stale_targets() as n"))).rows[0]!.n).toBe(0);

    await db.query("update public.post_targets set locked_at = now() - interval '1 hour' where post_id = $1", [postId]);
    await asService((tx) => tx.query("select public.fail_stale_targets()"));

    const target = await db.query<{ status: string; error: string }>("select status, error from public.post_targets where post_id = $1", [postId]);
    expect(target.rows[0]!.status).toBe("failed");
    expect(target.rows[0]!.error).toContain("not published twice");
    expect(await statusOf(postId)).toBe("failed");
  });

  it("requires a time on anything that is not a draft", async () => {
    await expect(
      db.query("insert into public.posts (workspace_id, content, status) values ($1, 'x', 'scheduled')", [ids.acme]),
    ).rejects.toThrow(/scheduled_posts_have_a_time/);
  });
});
