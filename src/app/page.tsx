import { redirect } from "next/navigation";
import { listMemberships, requireSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function Home() {
  await requireSession();
  const memberships = await listMemberships();
  const first = memberships[0];
  redirect(first ? `/w/${first.slug}` : "/workspaces/new");
}
