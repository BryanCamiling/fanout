import { serverEnv } from "@/lib/env";
import type { ProviderId } from "@/lib/providers/rules";
import { linkedin } from "@/lib/providers/server/linkedin";
import { facebook, instagram } from "@/lib/providers/server/meta";
import { tiktok } from "@/lib/providers/server/tiktok";
import type { ServerProvider } from "@/lib/providers/server/types";
import { x } from "@/lib/providers/server/x";
import { youtube } from "@/lib/providers/server/youtube";

export const serverProviders: Record<ProviderId, ServerProvider> = {
  facebook,
  instagram,
  linkedin,
  x,
  tiktok,
  youtube,
};

/** The redirect URI to register in each platform's developer console. */
export function callbackUrl(provider: ProviderId): string {
  return `${serverEnv.appUrl}/api/oauth/${provider}/callback`;
}
