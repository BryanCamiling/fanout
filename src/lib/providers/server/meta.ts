// Facebook Pages and Instagram (via Facebook Login) share one Meta app.
import { serverEnv } from "@/lib/env";
import { ProviderError, bearer, request } from "@/lib/providers/server/http";
import type {
  ConnectedAccount,
  PublishContext,
  PublishResult,
  ServerProvider,
} from "@/lib/providers/server/types";

const FACEBOOK_SCOPES = ["pages_show_list", "pages_manage_posts", "pages_read_engagement", "business_management"];
const INSTAGRAM_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "business_management",
  "instagram_basic",
  "instagram_content_publish",
];

const graph = () => `https://graph.facebook.com/${serverEnv.meta.graphVersion}`;
const graphVideo = () => `https://graph-video.facebook.com/${serverEnv.meta.graphVersion}`;

interface PageRecord {
  id: string;
  name: string;
  access_token?: string;
  picture?: { data?: { url?: string } };
  instagram_business_account?: { id: string; username?: string; profile_picture_url?: string };
}

function configured(): boolean {
  return Boolean(serverEnv.meta.appId && serverEnv.meta.appSecret);
}

function authUrl(scopes: string[], params: { state: string; redirectUri: string }): string {
  const query = new URLSearchParams({
    client_id: serverEnv.meta.appId ?? "",
    redirect_uri: params.redirectUri,
    state: params.state,
    response_type: "code",
    scope: scopes.join(","),
  });
  return `https://www.facebook.com/${serverEnv.meta.graphVersion}/dialog/oauth?${query}`;
}

/** Exchanges the code for a long-lived user token and lists the granted Pages. */
async function fetchPages(provider: "facebook" | "instagram", code: string, redirectUri: string): Promise<PageRecord[]> {
  const shortLived = await request<{ access_token: string }>(
    `${graph()}/oauth/access_token?${new URLSearchParams({
      client_id: serverEnv.meta.appId ?? "",
      client_secret: serverEnv.meta.appSecret ?? "",
      redirect_uri: redirectUri,
      code,
    })}`,
    { provider },
  );

  // Page tokens derived from a long-lived user token do not expire.
  const longLived = await request<{ access_token: string }>(
    `${graph()}/oauth/access_token?${new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: serverEnv.meta.appId ?? "",
      client_secret: serverEnv.meta.appSecret ?? "",
      fb_exchange_token: shortLived.data.access_token,
    })}`,
    { provider },
  );

  const pages: PageRecord[] = [];
  let next: string | undefined = `${graph()}/me/accounts?${new URLSearchParams({
    fields: "id,name,access_token,picture{url},instagram_business_account{id,username,profile_picture_url}",
    limit: "100",
  })}`;
  for (let page = 0; next && page < 10; page += 1) {
    const result: { data: { data?: PageRecord[]; paging?: { next?: string } } } = await request(next, {
      provider,
      headers: bearer(longLived.data.access_token),
    });
    pages.push(...(result.data.data ?? []));
    next = result.data.paging?.next;
  }
  return pages;
}

// ---------------------------------------------------------------------------
// Facebook Pages
// ---------------------------------------------------------------------------
async function publishFacebook(ctx: PublishContext): Promise<PublishResult> {
  const provider = "facebook" as const;
  const pageId = ctx.channel.externalId;
  const auth = bearer(ctx.tokens.accessToken);
  const images = ctx.media.filter((m) => m.kind === "image");
  const video = ctx.media.find((m) => m.kind === "video");

  if (video) {
    const result = await request<{ id: string }>(`${graphVideo()}/${pageId}/videos`, {
      provider,
      headers: auth,
      form: { file_url: video.url, description: ctx.text, title: ctx.title ?? undefined },
      idempotent: false,
      timeoutMs: 240_000,
    });
    return {
      kind: "published",
      externalId: result.data.id,
      url: `https://www.facebook.com/${pageId}/videos/${result.data.id}`,
    };
  }

  if (images.length === 1) {
    const image = images[0]!;
    const result = await request<{ id: string; post_id?: string }>(`${graph()}/${pageId}/photos`, {
      provider,
      headers: auth,
      form: { url: image.url, caption: ctx.text, alt_text_custom: image.altText ?? undefined },
      idempotent: false,
      timeoutMs: 120_000,
    });
    const id = result.data.post_id ?? result.data.id;
    return { kind: "published", externalId: id, url: `https://www.facebook.com/${id}` };
  }

  let attached: string | undefined;
  if (images.length > 1) {
    const ids: string[] = [];
    for (const image of images) {
      const upload = await request<{ id: string }>(`${graph()}/${pageId}/photos`, {
        provider,
        headers: auth,
        form: { url: image.url, published: false, alt_text_custom: image.altText ?? undefined },
        timeoutMs: 120_000,
      });
      ids.push(upload.data.id);
    }
    attached = JSON.stringify(ids.map((id) => ({ media_fbid: id })));
  }

  const result = await request<{ id: string }>(`${graph()}/${pageId}/feed`, {
    provider,
    headers: auth,
    form: { message: ctx.text, attached_media: attached },
    idempotent: false,
  });
  return { kind: "published", externalId: result.data.id, url: `https://www.facebook.com/${result.data.id}` };
}

export const facebook: ServerProvider = {
  id: "facebook",
  isConfigured: configured,
  authUrl: (params) => authUrl(FACEBOOK_SCOPES, params),
  async connect({ code, redirectUri }): Promise<ConnectedAccount[]> {
    const pages = await fetchPages("facebook", code, redirectUri);
    return pages
      .filter((page) => page.access_token)
      .map((page) => ({
        externalId: page.id,
        name: page.name,
        handle: null,
        avatarUrl: page.picture?.data?.url ?? null,
        scopes: FACEBOOK_SCOPES,
        tokens: { accessToken: page.access_token!, refreshToken: null, expiresAt: null },
      }));
  },
  publish: publishFacebook,
};

// ---------------------------------------------------------------------------
// Instagram (professional accounts linked to a Page)
// ---------------------------------------------------------------------------
type ContainerStatus = "FINISHED" | "IN_PROGRESS" | "ERROR" | "EXPIRED" | "PUBLISHED";

async function containerStatus(id: string, token: string): Promise<{ code: ContainerStatus; detail?: string }> {
  const result = await request<{ status_code: ContainerStatus; status?: string }>(
    `${graph()}/${id}?fields=status_code,status`,
    { provider: "instagram", headers: bearer(token) },
  );
  return { code: result.data.status_code, detail: result.data.status };
}

function containerFailed(status: { code: ContainerStatus; detail?: string }): ProviderError {
  return new ProviderError(
    `Instagram could not process the media (${status.code}${status.detail ? `: ${status.detail}` : ""}).`,
    { provider: "instagram" },
  );
}

async function publishInstagram(ctx: PublishContext): Promise<PublishResult> {
  const provider = "instagram" as const;
  const igId = ctx.channel.externalId;
  const token = ctx.tokens.accessToken;
  const auth = bearer(token);
  const waiting = (state: Record<string, unknown>): PublishResult => ({
    kind: "in_progress",
    state,
    retryInSeconds: 20,
  });

  if (ctx.media.length === 0) {
    throw new ProviderError("Instagram needs at least one image or video.", { provider });
  }

  const createContainer = async (form: Record<string, string | boolean | undefined>) => {
    const result = await request<{ id: string }>(`${graph()}/${igId}/media`, {
      provider,
      headers: auth,
      form,
      timeoutMs: 120_000,
    });
    return result.data.id;
  };

  let containerId = typeof ctx.state.containerId === "string" ? ctx.state.containerId : undefined;

  if (!containerId) {
    if (ctx.media.length === 1) {
      const item = ctx.media[0]!;
      containerId =
        item.kind === "video"
          ? await createContainer({ media_type: "REELS", video_url: item.url, caption: ctx.text })
          : await createContainer({ image_url: item.url, caption: ctx.text, alt_text: item.altText ?? undefined });
    } else {
      let childIds = Array.isArray(ctx.state.childIds) ? (ctx.state.childIds as string[]) : undefined;
      if (!childIds) {
        childIds = [];
        for (const item of ctx.media) {
          childIds.push(
            item.kind === "video"
              ? await createContainer({ media_type: "VIDEO", video_url: item.url, is_carousel_item: true })
              : await createContainer({ image_url: item.url, is_carousel_item: true }),
          );
        }
      }
      for (const childId of childIds) {
        const status = await containerStatus(childId, token);
        if (status.code === "ERROR" || status.code === "EXPIRED") throw containerFailed(status);
        if (status.code !== "FINISHED") return waiting({ childIds });
      }
      containerId = await createContainer({
        media_type: "CAROUSEL",
        children: childIds.join(","),
        caption: ctx.text,
      });
    }
  }

  const status = await containerStatus(containerId, token);
  if (status.code === "ERROR" || status.code === "EXPIRED") throw containerFailed(status);
  if (status.code === "IN_PROGRESS") return waiting({ containerId });

  const published = await request<{ id: string }>(`${graph()}/${igId}/media_publish`, {
    provider,
    headers: auth,
    form: { creation_id: containerId },
    idempotent: false,
  });

  let url: string | null = null;
  try {
    const permalink = await request<{ permalink?: string }>(`${graph()}/${published.data.id}?fields=permalink`, {
      provider,
      headers: auth,
    });
    url = permalink.data.permalink ?? null;
  } catch {
    // The post is live. A missing permalink is not worth failing over.
  }
  return { kind: "published", externalId: published.data.id, url };
}

export const instagram: ServerProvider = {
  id: "instagram",
  isConfigured: configured,
  authUrl: (params) => authUrl(INSTAGRAM_SCOPES, params),
  async connect({ code, redirectUri }): Promise<ConnectedAccount[]> {
    const pages = await fetchPages("instagram", code, redirectUri);
    return pages
      .filter((page) => page.access_token && page.instagram_business_account)
      .map((page) => {
        const account = page.instagram_business_account!;
        return {
          externalId: account.id,
          name: account.username ?? page.name,
          handle: account.username ?? null,
          avatarUrl: account.profile_picture_url ?? null,
          scopes: INSTAGRAM_SCOPES,
          meta: { pageId: page.id, pageName: page.name },
          tokens: { accessToken: page.access_token!, refreshToken: null, expiresAt: null },
        };
      });
  },
  publish: publishInstagram,
};
