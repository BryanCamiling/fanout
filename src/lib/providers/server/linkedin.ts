import { serverEnv } from "@/lib/env";
import { ProviderError, bearer, expiresAt, request } from "@/lib/providers/server/http";
import type {
  ConnectedAccount,
  MediaItem,
  PublishContext,
  PublishResult,
  ServerProvider,
  Tokens,
} from "@/lib/providers/server/types";
import { deriveTitle, escapeLinkedIn } from "@/lib/providers/text";

const provider = "linkedin" as const;
const MEMBER_SCOPES = ["openid", "profile", "w_member_social"];
const ORG_SCOPES = ["w_organization_social", "rw_organization_admin"];
const REST = "https://api.linkedin.com/rest";

function scopes(): string[] {
  return serverEnv.linkedin.organizations ? [...MEMBER_SCOPES, ...ORG_SCOPES] : MEMBER_SCOPES;
}

function headers(token: string): Record<string, string> {
  return {
    ...bearer(token),
    "LinkedIn-Version": serverEnv.linkedin.apiVersion,
    "X-Restli-Protocol-Version": "2.0.0",
  };
}

interface TokenResponse {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

async function tokenRequest(form: Record<string, string>): Promise<Tokens> {
  const result = await request<TokenResponse>("https://www.linkedin.com/oauth/v2/accessToken", {
    provider,
    form: {
      ...form,
      client_id: serverEnv.linkedin.clientId ?? "",
      client_secret: serverEnv.linkedin.clientSecret ?? "",
    },
  });
  return {
    accessToken: result.data.access_token,
    refreshToken: result.data.refresh_token ?? null,
    expiresAt: expiresAt(result.data.expires_in),
  };
}

async function listOrganizations(tokens: Tokens): Promise<ConnectedAccount[]> {
  const acls = await request<{ elements?: Array<{ organization?: string }> }>(
    `${REST}/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=100`,
    { provider, headers: headers(tokens.accessToken) },
  );
  const accounts: ConnectedAccount[] = [];
  for (const element of acls.data.elements ?? []) {
    const urn = element.organization;
    const id = urn?.split(":").pop();
    if (!urn || !id) continue;
    const org = await request<{ localizedName?: string; vanityName?: string }>(`${REST}/organizations/${id}`, {
      provider,
      headers: headers(tokens.accessToken),
    });
    accounts.push({
      externalId: urn,
      name: org.data.localizedName ?? `Organization ${id}`,
      handle: org.data.vanityName ?? null,
      avatarUrl: null,
      scopes: scopes(),
      meta: { kind: "organization" },
      tokens,
    });
  }
  return accounts;
}

async function uploadImage(owner: string, token: string, image: MediaItem): Promise<string> {
  const init = await request<{ value: { uploadUrl: string; image: string } }>(
    `${REST}/images?action=initializeUpload`,
    { provider, headers: headers(token), json: { initializeUploadRequest: { owner } } },
  );
  await request(init.data.value.uploadUrl, {
    provider,
    method: "PUT",
    headers: { ...bearer(token), "Content-Type": "application/octet-stream" },
    body: new Uint8Array(await image.read()),
    timeoutMs: 120_000,
  });
  return init.data.value.image;
}

interface VideoInit {
  value: {
    video: string;
    uploadToken: string;
    uploadInstructions: Array<{ uploadUrl: string; firstByte: number; lastByte: number }>;
  };
}

async function uploadVideo(owner: string, token: string, video: MediaItem): Promise<string> {
  const init = await request<VideoInit>(`${REST}/videos?action=initializeUpload`, {
    provider,
    headers: headers(token),
    json: {
      initializeUploadRequest: {
        owner,
        fileSizeBytes: video.size,
        uploadCaptions: false,
        uploadThumbnail: false,
      },
    },
  });

  const partIds: string[] = [];
  for (const part of init.data.value.uploadInstructions) {
    const chunk = await video.read(part.firstByte, part.lastByte);
    const uploaded = await request(part.uploadUrl, {
      provider,
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(chunk),
      timeoutMs: 180_000,
    });
    const etag = uploaded.headers.get("etag");
    if (!etag) throw new ProviderError("LinkedIn did not return an ETag for a video part.", { provider });
    partIds.push(etag.replace(/^"|"$/g, ""));
  }

  await request(`${REST}/videos?action=finalizeUpload`, {
    provider,
    headers: headers(token),
    json: {
      finalizeUploadRequest: {
        video: init.data.value.video,
        uploadToken: init.data.value.uploadToken,
        uploadedPartIds: partIds,
      },
    },
  });
  return init.data.value.video;
}

/** Returns true when LinkedIn has finished processing the asset. */
async function assetReady(kind: "images" | "videos", urn: string, token: string): Promise<boolean> {
  const result = await request<{ status?: string }>(`${REST}/${kind}/${encodeURIComponent(urn)}`, {
    provider,
    headers: headers(token),
  });
  if (result.data.status === "PROCESSING_FAILED") {
    throw new ProviderError("LinkedIn could not process the uploaded media.", { provider });
  }
  return result.data.status === "AVAILABLE";
}

async function publish(ctx: PublishContext): Promise<PublishResult> {
  const token = ctx.tokens.accessToken;
  const author = ctx.channel.externalId;
  const images = ctx.media.filter((m) => m.kind === "image");
  const video = ctx.media.find((m) => m.kind === "video");

  let imageUrns = Array.isArray(ctx.state.imageUrns) ? (ctx.state.imageUrns as string[]) : undefined;
  let videoUrn = typeof ctx.state.videoUrn === "string" ? ctx.state.videoUrn : undefined;

  if (video && !videoUrn) videoUrn = await uploadVideo(author, token, video);
  if (!video && images.length > 0 && !imageUrns) {
    imageUrns = [];
    for (const image of images) imageUrns.push(await uploadImage(author, token, image));
  }

  const state = { imageUrns, videoUrn };
  if (videoUrn && !(await assetReady("videos", videoUrn, token))) {
    return { kind: "in_progress", state, retryInSeconds: 30 };
  }
  for (const urn of imageUrns ?? []) {
    if (!(await assetReady("images", urn, token))) {
      return { kind: "in_progress", state, retryInSeconds: 10 };
    }
  }

  let content: Record<string, unknown> | undefined;
  if (videoUrn) {
    content = { media: { id: videoUrn, title: deriveTitle(ctx.title, ctx.text) || "Video" } };
  } else if (imageUrns && imageUrns.length === 1) {
    content = { media: { id: imageUrns[0], altText: images[0]?.altText ?? undefined } };
  } else if (imageUrns && imageUrns.length > 1) {
    content = {
      multiImage: {
        images: imageUrns.map((id, index) => ({ id, altText: images[index]?.altText ?? "" })),
      },
    };
  }

  const result = await request(`${REST}/posts`, {
    provider,
    headers: headers(token),
    idempotent: false,
    json: {
      author,
      commentary: escapeLinkedIn(ctx.text),
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
      ...(content ? { content } : {}),
    },
  });

  const urn = result.headers.get("x-restli-id") ?? result.headers.get("x-linkedin-id");
  if (!urn) {
    // Created (2xx) but no id header. Report success without a link.
    return { kind: "published", externalId: "unknown", url: null };
  }
  return { kind: "published", externalId: urn, url: `https://www.linkedin.com/feed/update/${urn}/` };
}

export const linkedin: ServerProvider = {
  id: "linkedin",
  isConfigured: () => Boolean(serverEnv.linkedin.clientId && serverEnv.linkedin.clientSecret),
  authUrl({ state, redirectUri }) {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: serverEnv.linkedin.clientId ?? "",
      redirect_uri: redirectUri,
      state,
      scope: scopes().join(" "),
    });
    return `https://www.linkedin.com/oauth/v2/authorization?${query}`;
  },
  async connect({ code, redirectUri }) {
    const tokens = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
    const me = await request<{ sub: string; name?: string; picture?: string }>(
      "https://api.linkedin.com/v2/userinfo",
      { provider, headers: bearer(tokens.accessToken) },
    );
    const accounts: ConnectedAccount[] = [
      {
        externalId: `urn:li:person:${me.data.sub}`,
        name: me.data.name ?? "LinkedIn profile",
        handle: null,
        avatarUrl: me.data.picture ?? null,
        scopes: scopes(),
        meta: { kind: "person" },
        tokens,
      },
    ];
    if (serverEnv.linkedin.organizations) {
      try {
        accounts.push(...(await listOrganizations(tokens)));
      } catch (error) {
        // The profile still connects when organization access is missing or not yet approved.
        console.warn("[linkedin] could not list organizations:", error);
      }
    }
    return accounts;
  },
  async refresh(tokens) {
    if (!tokens.refreshToken) {
      throw new ProviderError("LinkedIn access expired. Reconnect the channel.", { provider, authFailed: true });
    }
    const next = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    return { ...next, refreshToken: next.refreshToken ?? tokens.refreshToken };
  },
  publish,
};
