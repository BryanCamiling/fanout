import { serverEnv } from "@/lib/env";
import { ProviderError, bearer, expiresAt, request } from "@/lib/providers/server/http";
import { byteRanges } from "@/lib/providers/server/media-source";
import type {
  MediaItem,
  PublishContext,
  PublishResult,
  ServerProvider,
  Tokens,
} from "@/lib/providers/server/types";

const provider = "x" as const;
const API = "https://api.x.com/2";
const SCOPES = ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"];
const CHUNK = 4 * 1024 * 1024;

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

async function tokenRequest(form: Record<string, string>): Promise<Tokens> {
  const basic = Buffer.from(`${serverEnv.x.clientId ?? ""}:${serverEnv.x.clientSecret ?? ""}`).toString("base64");
  const result = await request<TokenResponse>(`${API}/oauth2/token`, {
    provider,
    headers: { Authorization: `Basic ${basic}` },
    form,
  });
  return {
    accessToken: result.data.access_token,
    refreshToken: result.data.refresh_token ?? null,
    expiresAt: expiresAt(result.data.expires_in),
  };
}

interface ProcessingInfo {
  state: "pending" | "in_progress" | "succeeded" | "failed";
  check_after_secs?: number;
  error?: { message?: string };
}

interface MediaResponse {
  data: { id: string; processing_info?: ProcessingInfo };
}

function category(item: MediaItem): string {
  if (item.kind === "video") return "tweet_video";
  return item.mimeType === "image/gif" ? "tweet_gif" : "tweet_image";
}

async function uploadMedia(item: MediaItem, token: string): Promise<{ id: string; processing?: ProcessingInfo }> {
  const init = await request<MediaResponse>(`${API}/media/upload/initialize`, {
    provider,
    headers: bearer(token),
    json: { media_type: item.mimeType, total_bytes: item.size, media_category: category(item) },
  });
  const id = init.data.data.id;

  let index = 0;
  for (const range of byteRanges(item.size, CHUNK)) {
    const chunk = await item.read(range.start, range.end);
    const form = new FormData();
    form.set("segment_index", String(index));
    form.set("media", new Blob([new Uint8Array(chunk)], { type: "application/octet-stream" }), "chunk");
    await request(`${API}/media/upload/${id}/append`, {
      provider,
      headers: bearer(token),
      body: form,
      timeoutMs: 120_000,
    });
    index += 1;
  }

  const done = await request<MediaResponse>(`${API}/media/upload/${id}/finalize`, {
    provider,
    method: "POST",
    headers: bearer(token),
  });
  return { id, processing: done.data.data.processing_info };
}

async function processingState(id: string, token: string): Promise<ProcessingInfo | undefined> {
  const result = await request<MediaResponse>(`${API}/media/upload?command=STATUS&media_id=${id}`, {
    provider,
    headers: bearer(token),
  });
  return result.data.data.processing_info;
}

function stillProcessing(info: ProcessingInfo | undefined): boolean {
  if (!info || info.state === "succeeded") return false;
  if (info.state === "failed") {
    throw new ProviderError(`X could not process the media${info.error?.message ? `: ${info.error.message}` : "."}`, {
      provider,
    });
  }
  return true;
}

async function publish(ctx: PublishContext): Promise<PublishResult> {
  const token = ctx.tokens.accessToken;
  let mediaIds = Array.isArray(ctx.state.mediaIds) ? (ctx.state.mediaIds as string[]) : undefined;
  let waitSeconds = 0;

  if (!mediaIds) {
    mediaIds = [];
    for (const item of ctx.media) {
      const uploaded = await uploadMedia(item, token);
      mediaIds.push(uploaded.id);
      if (stillProcessing(uploaded.processing)) {
        waitSeconds = Math.max(waitSeconds, uploaded.processing?.check_after_secs ?? 5);
      }
    }
  } else {
    for (const id of mediaIds) {
      const info = await processingState(id, token);
      if (stillProcessing(info)) waitSeconds = Math.max(waitSeconds, info?.check_after_secs ?? 5);
    }
  }

  if (waitSeconds > 0) {
    return { kind: "in_progress", state: { mediaIds }, retryInSeconds: Math.min(Math.max(waitSeconds, 5), 60) };
  }

  const result = await request<{ data: { id: string } }>(`${API}/tweets`, {
    provider,
    headers: bearer(token),
    idempotent: false,
    json: {
      text: ctx.text,
      ...(mediaIds.length > 0 ? { media: { media_ids: mediaIds } } : {}),
    },
  });

  const id = result.data.data.id;
  const handle = ctx.channel.handle;
  return {
    kind: "published",
    externalId: id,
    url: handle ? `https://x.com/${handle}/status/${id}` : `https://x.com/i/web/status/${id}`,
  };
}

export const x: ServerProvider = {
  id: "x",
  isConfigured: () => Boolean(serverEnv.x.clientId && serverEnv.x.clientSecret),
  authUrl({ state, redirectUri, codeChallenge }) {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: serverEnv.x.clientId ?? "",
      redirect_uri: redirectUri,
      scope: SCOPES.join(" "),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    });
    return `https://x.com/i/oauth2/authorize?${query}`;
  },
  async connect({ code, redirectUri, codeVerifier }) {
    const tokens = await tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    const me = await request<{ data: { id: string; name: string; username: string; profile_image_url?: string } }>(
      `${API}/users/me?user.fields=profile_image_url`,
      { provider, headers: bearer(tokens.accessToken) },
    );
    return [
      {
        externalId: me.data.data.id,
        name: me.data.data.name,
        handle: me.data.data.username,
        avatarUrl: me.data.data.profile_image_url ?? null,
        scopes: SCOPES,
        tokens,
      },
    ];
  },
  async refresh(tokens) {
    if (!tokens.refreshToken) {
      throw new ProviderError("X access expired. Reconnect the channel.", { provider, authFailed: true });
    }
    // X rotates refresh tokens: the new one must replace the old one.
    try {
      return await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    } catch (error) {
      if (error instanceof ProviderError && error.status === 400) {
        throw new ProviderError("X rejected the saved refresh token. Reconnect the channel.", {
          provider,
          authFailed: true,
        });
      }
      throw error;
    }
  },
  publish,
};
