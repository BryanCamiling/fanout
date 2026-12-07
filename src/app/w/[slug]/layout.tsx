import Link from "next/link";
import { listMemberships, requireWorkspace } from "@/lib/auth";
import { canCreateWorkspace, currentMode } from "@/lib/mode";
import { createAdminClient } from "@/lib/supabase/admin";
import { canEdit } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const ctx = await requireWorkspace(slug);
  const memberships = await listMemberships();
  const mode = currentMode();
  const mayCreate = await canCreateWorkspace(createAdminClient(), ctx.profile);
  const base = `/w/${ctx.workspace.slug}`;

  const links = [
    { href: base, label: "Calendar" },
    { href: `${base}/channels`, label: "Channels" },
    { href: `${base}/settings`, label: "Settings" },
  ];

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3">
          <Link href={base} className="font-serif text-xl font-semibold tracking-tight">
            Fanout
          </Link>

          <details className="relative">
            <summary className="btn btn-sm list-none">
              {ctx.workspace.name}
              <span aria-hidden className="text-muted">
                ▾
              </span>
            </summary>
            <div className="card absolute left-0 z-20 mt-1 w-64 p-1 shadow-lg">
              <p className="eyebrow px-2 py-1.5">{mode.label}</p>
              {memberships.map((item) => (
                <Link
                  key={item.id}
                  href={`/w/${item.slug}`}
                  className={`block rounded px-2 py-1.5 text-sm hover:bg-wash ${item.id === ctx.workspace.id ? "font-semibold" : ""}`}
                >
                  {item.name}
                </Link>
              ))}
              {mayCreate ? (
                <Link
                  href="/workspaces/new"
                  className="mt-1 block rounded border-t border-line px-2 py-1.5 text-sm text-accent hover:bg-wash"
                >
                  + New {mode.workspaceNoun}
                </Link>
              ) : null}
            </div>
          </details>

          <nav className="flex items-center gap-1" aria-label="Workspace">
            {links.map((link) => (
              <Link key={link.href} href={link.href} className="rounded px-2.5 py-1.5 text-sm hover:bg-wash">
                {link.label}
              </Link>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-3">
            {canEdit(ctx.role) ? (
              <Link href={`${base}/compose`} className="btn btn-primary btn-sm">
                New post
              </Link>
            ) : null}
            <form action="/auth/signout" method="post">
              <button type="submit" className="cursor-pointer text-sm text-muted underline" title={ctx.profile.email}>
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-8">{children}</main>
    </div>
  );
}
