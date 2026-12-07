import { serverEnv } from "@/lib/env";
import { ProviderError, bearer, expiresAt, request } from "@/lib/providers/server/http";
import type {
  PublishContext,
  PublishResult,
  ServerProvider,
  Tokens,
} from "@/lib/providers/server/types";

const provider = "tiktok" as const;
const API = "https://open.tiktokapis.com/v2";
const SCOPES = ["user.info.basic", "video.publish"];
const MB = 1024 * 1024;

interface Envelope<T> {
  data?: T;
  error?: { code?: string; message?: string; log_id?: string };
}

/** TikTok reports failures inside the body, sometimes with HTTP 200. */
function unwrap<T>(body: Envelope<T>): T {
  const code = body.error?.code;
  if (code && code !== "ok") {
    const authFailed = code === "access_token_invalid" || code === "scope_not_authorized";
    throw new ProviderError(`TikTok error ${code}${body.error?.message ? `: ${body.error.message}` : ""}`, {
      provider,
      authFailed,
      retryable: code === "rate_limit_exceeded",
    });
  }
  return (body.data ?? {}) as T;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  open_id?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(form: Record<string, string>): Promise<Tokens & { openId?: string }> {
  const result = await request<TokenResponse>(`${API}/oauth/token/`, {
    provider,
    form: {
      ...form,
      client_key: serverEnv.tiktok.clientKey ?? "",
      client_secret: serverEnv.tiktok.clientSecret ?? "",
    },
  });
  if (!result.data.access_token) {
    throw new ProviderError(
      `TikTok did not issue a token${result.data.error_description ? `: ${result.data.error_description}` : "."}`,
      { provider, authFailed: true },
    );
  }
  return {
    accessToken: result.data.access_token,
    refreshToken: result.data.refresh_token ?? null,
    expiresAt: expiresAt(result.data.expires_in),
    openId: result.data.open_id,
  };
}

/**
 * TikTok chunk rules: chunks are 5 to 64 MB, the last chunk absorbs the
 * remainder, and total_chunk_count is floor(size / chunk_size).
 */
export function tiktokChunks(size: number): { chunkSize: number; ranges: Array<{ start: number; end: number }> } {
  if (size <= 64 * MB) {
    return { chunkSize: size, ranges: [{ start: 0, end: size - 1 }] };
  }
  const chunkSize = 10 * MB;
  const count = Math.floor(size / chunkSize);
  const ranges: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < count; index += 1) {
    const start = index * chunkSize;
    const end = index === count - 1 ? size - 1 : start + chunkSize - 1;
    ranges.push({ start, end });
  }
  return { chunkSize, ranges };
}

interface CreatorInfo {
  privacy_level_options?: string[];
  comment_disabled?: boolean;
  duet_disabled?: boolean;
  stitch_disabled?: boolean;
}

interface PublishStatus {
  status?: "PROCESSING_UPLOAD" | "PROCESSING_DOWNLOAD" | "SEND_TO_USER_INBOX" | "PUBLISH_COMPLETE" | "FAILED";
  fail_reason?: string;
  publicaly_available_post_id?: Array<string | number>;
}

async function publish(ctx: PublishContext): Promise<PublishResult> {
  const token = ctx.tokens.accessToken;
  const jsonHeaders = { ...bearer(token), "Content-Type": "application/json; charset=UTF-8" };
  let publishId = typeof ctx.state.publishId === "string" ? ctx.state.publishId : undefined;

  if (!publishId) {
    const video = ctx.media.find((m) => m.kind === "video");
    if (!video) throw new ProviderError("TikTok needs a video.", { provider });

    const creator = unwrap(
      (
        await request<Envelope<CreatorInfo>>(`${API}/post/publish/creator_info/query/`, {
          provider,
          method: "POST",
          headers: jsonHeaders,
        })
      ).data,
    );
    const options = creator.privacy_level_options ?? [];
    const wanted = serverEnv.tiktok.defaultPrivacy;
    const privacy = options.includes(wanted) ? wanted : options.includes("SELF_ONLY") ? "SELF_ONLY" : options[0];
    if (!privacy) throw new ProviderError("TikTok returned no privacy options for this account.", { provider });

    const { chunkSize, ranges } = tiktokChunks(video.size);
    const init = unwrap(
      (
        await request<Envelope<{ publish_id: string; upload_url: string }>>(`${API}/post/publish/video/init/`, {
          provider,
          headers: jsonHeaders,
          json: {
            post_info: {
              title: ctx.text,
              privacy_level: privacy,
              disable_comment: creator.comment_disabled ?? false,
              disable_duet: creator.duet_disabled ?? false,
              disable_stitch: creator.stitch_disabled ?? false,
            },
            source_info: {
              source: "FILE_UPLOAD",
              video_size: video.size,
              chunk_size: chunkSize,
              total_chunk_count: ranges.length,
            },
          },
        })
      ).data,
    );

    for (const [index, range] of ranges.entries()) {
      const chunk = await video.read(range.start, range.end);
      await request(init.upload_url, {
        provider,
        method: "PUT",
        headers: {
          "Content-Type": video.mimeType,
          "Content-Range": `bytes ${range.start}-${range.end}/${video.size}`,
        },
        body: new Uint8Array(chunk),
        // TikTok publishes as soon as the last chunk lands, so that one is never retried blindly.
        idempotent: index !== ranges.length - 1,
        timeoutMs: 240_000,
      });
    }
    publishId = init.publish_id;
  }

  let status: PublishStatus;
  try {
    status = unwrap(
      (
        await request<Envelope<PublishStatus>>(`${API}/post/publish/status/fetch/`, {
          provider,
          headers: jsonHeaders,
          json: { publish_id: publishId },
        })
      ).data,
    );
  } catch (error) {
    // The upload is done. Keep the publish id so a retry checks status instead of uploading again.
    if (error instanceof ProviderError && error.retryable) {
      return { kind: "in_progress", state: { publishId }, retryInSeconds: 30 };
    }
    throw error;
  }

  if (status.status === "FAILED") {
    throw new ProviderError(`TikTok rejected the video${status.fail_reason ? `: ${status.fail_reason}` : "."}`, {
      provider,
    });
  }
  if (status.status !== "PUBLISH_COMPLETE") {
    return { kind: "in_progress", state: { publishId }, retryInSeconds: 20 };
  }

  const postId = status.publicaly_available_post_id?.[0];
  const handle = ctx.channel.handle;
  return {
    kind: "published",
    externalId: postId !== undefined ? String(postId) : publishId,
    url: postId !== undefined && handle ? `https://www.tiktok.com/@${handle}/video/${postId}` : null,
  };
}

export const tiktok: ServerProvider = {
  id: "tiktok",
  isConfigured: () => Boolean(serverEnv.tiktok.clientKey && serverEnv.tiktok.clientSecret),
  authUrl({ state, redirectUri }) {
    const query = new URLSearchParams({
      client_key: serverEnv.tiktok.clientKey ?? "",
      scope: SCOPES.join(","),
      response_type: "code",
      redirect_uri: redirectUri,
      state,
    });
    return `https://www.tiktok.com/v2/auth/authorize/?${query}`;
  },
  async connect({ code, redirectUri }) {
    const tokens = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
    const info = unwrap(
      (
        await request<Envelope<{ user?: { open_id?: string; display_name?: string; avatar_url?: string } }>>(
          `${API}/user/info/?fields=open_id,display_name,avatar_url`,
          { provider, headers: bearer(tokens.accessToken) },
        )
      ).data,
    );
    const externalId = info.user?.open_id ?? tokens.openId;
    if (!externalId) throw new ProviderError("TikTok did not return an account id.", { provider });
    return [
      {
        externalId,
        name: info.user?.display_name ?? "TikTok account",
        handle: null,
        avatarUrl: info.user?.avatar_url ?? null,
        scopes: SCOPES,
        tokens: { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt },
      },
    ];
  },
  async refresh(tokens) {
    if (!tokens.refreshToken) {
      throw new ProviderError("TikTok access expired. Reconnect the channel.", { provider, authFailed: true });
    }
    const next = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    return {
      accessToken: next.accessToken,
      refreshToken: next.refreshToken ?? tokens.refreshToken,
      expiresAt: next.expiresAt,
    };
  },
  publish,
};
