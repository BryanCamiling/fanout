import { NextResponse, type NextRequest } from "next/server";
import { getSession, listMemberships } from "@/lib/auth";
import { pkceChallenge, randomToken } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { saveOAuthState } from "@/lib/oauth-state";
import { PROVIDERS, isProviderId } from "@/lib/providers/rules";
import { callbackUrl, serverProviders } from "@/lib/providers/server/index";
import { canAdmin } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ provider: string }> }) {
  const { provider: id } = await context.params;
  if (!isProviderId(id)) return new NextResponse("Unknown provider", { status: 404 });

  const base = serverEnv.appUrl;
  const session = await getSession();
  if (!session) return NextResponse.redirect(`${base}/login`);

  const slug = request.nextUrl.searchParams.get("w") ?? "";
  const membership = (await listMemberships()).find((item) => item.slug === slug);
  if (!membership) return new NextResponse("Workspace not found", { status: 404 });

  const channelsPage = `${base}/w/${membership.slug}/channels`;
  const fail = (message: string) => NextResponse.redirect(`${channelsPage}?error=${encodeURIComponent(message)}`);

  if (!canAdmin(membership.role)) return fail("Only workspace owners and admins can connect channels.");

  const provider = serverProviders[id];
  if (!provider.isConfigured()) {
    return fail(`${PROVIDERS[id].label} is not configured on this server yet. Add its app credentials first.`);
  }

  const state = randomToken(24);
  const codeVerifier = randomToken(48);
  await saveOAuthState({
    state,
    provider: id,
    workspaceId: membership.id,
    workspaceSlug: membership.slug,
    userId: session.user.id,
    codeVerifier,
    createdAt: Date.now(),
  });

  return NextResponse.redirect(
    provider.authUrl({ state, redirectUri: callbackUrl(id), codeChallenge: pkceChallenge(codeVerifier) }),
  );
}
