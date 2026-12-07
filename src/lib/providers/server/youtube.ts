import { serverEnv } from "@/lib/env";
import { ProviderError, bearer, expiresAt, request } from "@/lib/providers/server/http";
import { byteRanges } from "@/lib/providers/server/media-source";
import type {
  PublishContext,
  PublishResult,
  ServerProvider,
  Tokens,
} from "@/lib/providers/server/types";
import { deriveTitle } from "@/lib/providers/text";

const provider = "youtube" as const;
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];
// Resumable upload chunks must be multiples of 256 KB.
const CHUNK = 8 * 1024 * 1024;

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

async function tokenRequest(form: Record<string, string>): Promise<Tokens> {
  const result = await request<TokenResponse>("https://oauth2.googleapis.com/token", {
    provider,
    form: {
      ...form,
      client_id: serverEnv.google.clientId ?? "",
      client_secret: serverEnv.google.clientSecret ?? "",
    },
  });
  return {
    accessToken: result.data.access_token,
    refreshToken: result.data.refresh_token ?? null,
    expiresAt: expiresAt(result.data.expires_in),
  };
}

async function publish(ctx: PublishContext): Promise<PublishResult> {
  const token = ctx.tokens.accessToken;
  const video = ctx.media.find((m) => m.kind === "video");
  if (!video) throw new ProviderError("YouTube needs a video.", { provider });

  const session = await request(
    "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    {
      provider,
      headers: {
        ...bearer(token),
        "X-Upload-Content-Length": String(video.size),
        "X-Upload-Content-Type": video.mimeType,
      },
      json: {
        snippet: {
          title: deriveTitle(ctx.title, ctx.text, 100) || "Untitled",
          description: ctx.text,
          categoryId: "22",
        },
        status: { privacyStatus: serverEnv.google.youtubePrivacy, selfDeclaredMadeForKids: false },
      },
    },
  );
  const uploadUrl = session.headers.get("location");
  if (!uploadUrl) throw new ProviderError("YouTube did not start an upload session.", { provider });

  const ranges = byteRanges(video.size, CHUNK);
  let videoId: string | undefined;
  for (const [index, range] of ranges.entries()) {
    const last = index === ranges.length - 1;
    const chunk = await video.read(range.start, range.end);
    const response = await request<{ id?: string }>(uploadUrl, {
      provider,
      method: "PUT",
      headers: {
        "Content-Type": video.mimeType,
        "Content-Range": `bytes ${range.start}-${range.end}/${video.size}`,
      },
      body: new Uint8Array(chunk),
      // The video only exists once the last chunk lands.
      idempotent: !last,
      okStatuses: [308],
      timeoutMs: 240_000,
    });
    if (last) videoId = response.data?.id;
  }

  if (!videoId) {
    throw new ProviderError("YouTube finished the upload without returning a video id. Check the channel.", {
      provider,
      outcomeUnknown: true,
    });
  }
  return { kind: "published", externalId: videoId, url: `https://youtu.be/${videoId}` };
}

export const youtube: ServerProvider = {
  id: "youtube",
  isConfigured: () => Boolean(serverEnv.google.clientId && serverEnv.google.clientSecret),
  authUrl({ state, redirectUri }) {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: serverEnv.google.clientId ?? "",
      redirect_uri: redirectUri,
      scope: SCOPES.join(" "),
      state,
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
  },
  async connect({ code, redirectUri }) {
    const tokens = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
    const channels = await request<{
      items?: Array<{
        id: string;
        snippet?: { title?: string; customUrl?: string; thumbnails?: { default?: { url?: string } } };
      }>;
    }>("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      provider,
      headers: bearer(tokens.accessToken),
    });
    const items = channels.data.items ?? [];
    if (items.length === 0) {
      throw new ProviderError("This Google account has no YouTube channel.", { provider });
    }
    return items.map((item) => ({
      externalId: item.id,
      name: item.snippet?.title ?? "YouTube channel",
      handle: item.snippet?.customUrl?.replace(/^@/, "") ?? null,
      avatarUrl: item.snippet?.thumbnails?.default?.url ?? null,
      scopes: SCOPES,
      tokens,
    }));
  },
  async refresh(tokens) {
    if (!tokens.refreshToken) {
      throw new ProviderError("YouTube access expired. Reconnect the channel.", { provider, authFailed: true });
    }
    const next = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    // Google does not send a new refresh token on refresh.
    return { ...next, refreshToken: next.refreshToken ?? tokens.refreshToken };
  },
  publish,
};
