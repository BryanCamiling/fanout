// Provider tests run against a scripted fetch. They pin the request shapes we
// send (URLs, headers, bodies, ordering) and how responses are interpreted.
// They do not prove the live platforms accept those requests.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderError, request } from "@/lib/providers/server/http";
import { linkedin } from "@/lib/providers/server/linkedin";
import { facebook, instagram } from "@/lib/providers/server/meta";
import { tiktok } from "@/lib/providers/server/tiktok";
import type { MediaItem, PublishContext } from "@/lib/providers/server/types";
import { x } from "@/lib/providers/server/x";
import { youtube } from "@/lib/providers/server/youtube";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = { status?: number; json?: unknown; headers?: Record<string, string>; throws?: Error };
type Route = [match: string | RegExp, reply: Reply | ((call: Call) => Reply)];

let calls: Call[] = [];

function script(routes: Route[]) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const headers = Object.fromEntries(
        Object.entries((init.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]),
      );
      let body: unknown = init.body;
      if (typeof init.body === "string") {
        const raw = init.body;
        try {
          body = JSON.parse(raw);
        } catch {
          body = Object.fromEntries(new URLSearchParams(raw));
        }
      }
      const call: Call = { url, method: init.method ?? "GET", headers, body };
      calls.push(call);

      const route = routes.find(([match]) => (typeof match === "string" ? url.includes(match) : match.test(url)));
      if (!route) throw new Error(`Unexpected request in test: ${call.method} ${url}`);
      const reply = typeof route[1] === "function" ? route[1](call) : route[1];
      if (reply.throws) throw reply.throws;
      const status = reply.status ?? 200;
      if (status === 308) return fakeResponse(308, reply.headers);
      const empty = status === 204 || reply.json === undefined;
      return new Response(empty ? null : JSON.stringify(reply.json), { status, headers: reply.headers });
    }),
  );
}

// The Response constructor refuses some status codes, so build a minimal stand-in.
function fakeResponse(status: number, headers: Record<string, string> = {}): Response {
  return { ok: false, status, headers: new Headers(headers), text: async () => "" } as unknown as Response;
}

function media(kind: "image" | "video", size: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: `${kind}-${size}`,
    kind,
    mimeType: kind === "image" ? "image/jpeg" : "video/mp4",
    size,
    url: `https://storage.test/${kind}-${size}`,
    altText: null,
    read: vi.fn(async (start?: number, end?: number) =>
      Buffer.alloc(start !== undefined && end !== undefined ? end - start + 1 : size, 1),
    ),
    ...overrides,
  };
}

function context(overrides: Partial<PublishContext> = {}): PublishContext {
  return {
    text: "Hello from Fanout",
    title: null,
    media: [],
    channel: { externalId: "acct-1", handle: "fanout", meta: {} },
    tokens: { accessToken: "token-abc", refreshToken: "refresh-abc", expiresAt: null },
    state: {},
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("META_APP_ID", "meta-id");
  vi.stubEnv("META_APP_SECRET", "meta-secret");
  vi.stubEnv("META_GRAPH_VERSION", "v26.0");
  vi.stubEnv("LINKEDIN_CLIENT_ID", "li-id");
  vi.stubEnv("LINKEDIN_CLIENT_SECRET", "li-secret");
  vi.stubEnv("LINKEDIN_API_VERSION", "202608");
  vi.stubEnv("X_CLIENT_ID", "x-id");
  vi.stubEnv("X_CLIENT_SECRET", "x-secret");
  vi.stubEnv("TIKTOK_CLIENT_KEY", "tt-key");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "tt-secret");
  vi.stubEnv("GOOGLE_CLIENT_ID", "g-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "g-secret");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("request()", () => {
  it("marks 401 as an auth failure and never retries it", async () => {
    script([["api.test", { status: 401, json: { error: { message: "token expired" } } }]]);
    const error = await request("https://api.test/x", { provider: "x" }).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.authFailed).toBe(true);
    expect(error.retryable).toBe(false);
    expect(error.message).toContain("token expired");
  });

  it("retries rate limits and idempotent server errors", async () => {
    script([["api.test/limited", { status: 429, json: {} }], ["api.test/down", { status: 503, json: {} }]]);
    expect((await request("https://api.test/limited", { provider: "x", idempotent: false }).catch((e) => e)).retryable).toBe(true);
    expect((await request("https://api.test/down", { provider: "x" }).catch((e) => e)).retryable).toBe(true);
  });

  it("does not retry a publish call whose outcome is unknown", async () => {
    script([["api.test/down", { status: 502, json: {} }], ["api.test/dead", { throws: new Error("socket hang up") }]]);
    const serverError = await request("https://api.test/down", { provider: "x", idempotent: false, json: {} }).catch((e) => e);
    expect(serverError.retryable).toBe(false);
    expect(serverError.outcomeUnknown).toBe(true);
    const dropped = await request("https://api.test/dead", { provider: "x", idempotent: false, json: {} }).catch((e) => e);
    expect(dropped.retryable).toBe(false);
    expect(dropped.outcomeUnknown).toBe(true);
    expect(dropped.message).toContain("Check the channel");
  });

  it("does not retry ordinary client errors", async () => {
    script([["api.test", { status: 400, json: { message: "bad input" } }]]);
    const error = await request("https://api.test/x", { provider: "x" }).catch((e) => e);
    expect(error.retryable).toBe(false);
    expect(error.message).toBe("x returned 400: bad input");
  });
});

describe("OAuth URLs", () => {
  const params = { state: "st4te", redirectUri: "https://app.test/api/oauth/p/callback", codeChallenge: "chal" };

  it("builds each provider's authorize URL with its scopes", () => {
    const fb = new URL(facebook.authUrl(params));
    expect(fb.origin + fb.pathname).toBe("https://www.facebook.com/v26.0/dialog/oauth");
    expect(fb.searchParams.get("scope")).toContain("pages_manage_posts");
    expect(new URL(instagram.authUrl(params)).searchParams.get("scope")).toContain("instagram_content_publish");

    const li = new URL(linkedin.authUrl(params));
    expect(li.searchParams.get("scope")).toBe("openid profile w_member_social");

    const xUrl = new URL(x.authUrl(params));
    expect(xUrl.searchParams.get("code_challenge")).toBe("chal");
    expect(xUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(xUrl.searchParams.get("scope")).toContain("media.write");

    const tt = new URL(tiktok.authUrl(params));
    expect(tt.searchParams.get("client_key")).toBe("tt-key");
    expect(tt.searchParams.get("scope")).toBe("user.info.basic,video.publish");

    const yt = new URL(youtube.authUrl(params));
    expect(yt.searchParams.get("access_type")).toBe("offline");
    for (const url of [fb, li, xUrl, tt, yt]) expect(url.searchParams.get("state")).toBe("st4te");
  });

  it("adds LinkedIn organization scopes only when enabled", () => {
    vi.stubEnv("LINKEDIN_ENABLE_ORGANIZATIONS", "true");
    expect(new URL(linkedin.authUrl(params)).searchParams.get("scope")).toContain("w_organization_social");
  });
});

describe("facebook", () => {
  it("lists Pages with long-lived tokens on connect", async () => {
    script([
      [/oauth\/access_token\?.*code=/, { json: { access_token: "short" } }],
      [/oauth\/access_token\?.*fb_exchange_token=short/, { json: { access_token: "long" } }],
      ["/me/accounts", { json: { data: [{ id: "111", name: "Acme", access_token: "page-token" }, { id: "222", name: "No token" }] } }],
    ]);
    const accounts = await facebook.connect({ code: "c0de", redirectUri: "https://app.test/cb", codeVerifier: "" });
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ externalId: "111", name: "Acme", tokens: { accessToken: "page-token", expiresAt: null } });
    expect(calls[2]!.headers.authorization).toBe("Bearer long");
  });

  it("posts text to the Page feed", async () => {
    script([["/acct-1/feed", { json: { id: "acct-1_999" } }]]);
    const result = await facebook.publish(context());
    expect(result).toEqual({ kind: "published", externalId: "acct-1_999", url: "https://www.facebook.com/acct-1_999" });
    expect(calls[0]!.url).toBe("https://graph.facebook.com/v26.0/acct-1/feed");
    expect(calls[0]!.body).toEqual({ message: "Hello from Fanout" });
    expect(calls[0]!.headers.authorization).toBe("Bearer token-abc");
  });

  it("uploads several photos unpublished, then attaches them to one post", async () => {
    let n = 0;
    script([
      ["/acct-1/photos", () => ({ json: { id: `photo-${(n += 1)}` } })],
      ["/acct-1/feed", { json: { id: "acct-1_1000" } }],
    ]);
    await facebook.publish(context({ media: [media("image", 100), media("image", 200)] }));
    expect(calls.map((call) => call.url.split("/").pop())).toEqual(["photos", "photos", "feed"]);
    expect(calls[0]!.body).toMatchObject({ url: "https://storage.test/image-100", published: "false" });
    expect(JSON.parse((calls[2]!.body as Record<string, string>).attached_media!)).toEqual([
      { media_fbid: "photo-1" },
      { media_fbid: "photo-2" },
    ]);
  });

  it("sends video by URL to the video host", async () => {
    script([["graph-video.facebook.com", { json: { id: "vid-1" } }]]);
    const result = await facebook.publish(context({ media: [media("video", 5000)] }));
    expect(calls[0]!.body).toMatchObject({ file_url: "https://storage.test/video-5000", description: "Hello from Fanout" });
    expect(result).toMatchObject({ kind: "published", externalId: "vid-1" });
  });
});

describe("instagram", () => {
  it("only connects Pages that have a linked professional account", async () => {
    script([
      [/oauth\/access_token/, { json: { access_token: "tok" } }],
      [
        "/me/accounts",
        {
          json: {
            data: [
              { id: "1", name: "With IG", access_token: "p1", instagram_business_account: { id: "ig-1", username: "acme" } },
              { id: "2", name: "Without IG", access_token: "p2" },
            ],
          },
        },
      ],
    ]);
    const accounts = await instagram.connect({ code: "c", redirectUri: "https://app.test/cb", codeVerifier: "" });
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ externalId: "ig-1", handle: "acme", meta: { pageId: "1" } });
  });

  it("publishes a single image in one pass", async () => {
    script([
      ["/acct-1/media_publish", { json: { id: "ig-post-1" } }],
      ["/acct-1/media", { json: { id: "container-1" } }],
      ["/container-1?fields=status_code", { json: { status_code: "FINISHED" } }],
      ["/ig-post-1?fields=permalink", { json: { permalink: "https://www.instagram.com/p/abc/" } }],
    ]);
    const result = await instagram.publish(context({ media: [media("image", 100)] }));
    expect(result).toEqual({ kind: "published", externalId: "ig-post-1", url: "https://www.instagram.com/p/abc/" });
    expect(calls[0]!.body).toEqual({ image_url: "https://storage.test/image-100", caption: "Hello from Fanout" });
    expect(calls[2]!.body).toEqual({ creation_id: "container-1" });
  });

  it("waits for a reel to process, then resumes from the saved container", async () => {
    script([
      ["/acct-1/media", { json: { id: "container-9" } }],
      ["/container-9?fields=status_code", { json: { status_code: "IN_PROGRESS" } }],
    ]);
    const first = await instagram.publish(context({ media: [media("video", 9000)] }));
    expect(first).toEqual({ kind: "in_progress", state: { containerId: "container-9" }, retryInSeconds: 20 });
    expect(calls[0]!.body).toMatchObject({ media_type: "REELS", video_url: "https://storage.test/video-9000" });

    script([
      ["/container-9?fields=status_code", { json: { status_code: "FINISHED" } }],
      ["/acct-1/media_publish", { json: { id: "ig-post-9" } }],
      ["?fields=permalink", { status: 500, json: {} }],
    ]);
    const second = await instagram.publish(context({ media: [media("video", 9000)], state: { containerId: "container-9" } }));
    // No second container is created, and a failed permalink lookup does not fail the post.
    expect(calls.some((call) => call.url.endsWith("/acct-1/media"))).toBe(false);
    expect(second).toEqual({ kind: "published", externalId: "ig-post-9", url: null });
  });

  it("builds a carousel from child containers", async () => {
    let n = 0;
    script([
      ["/acct-1/media_publish", { json: { id: "ig-post-2" } }],
      ["/acct-1/media", () => ({ json: { id: `c-${(n += 1)}` } })],
      [/\/c-\d\?fields=status_code/, { json: { status_code: "FINISHED" } }],
      ["?fields=permalink", { json: {} }],
    ]);
    await instagram.publish(context({ media: [media("image", 1), media("image", 2)] }));
    const creates = calls.filter((call) => call.url.endsWith("/acct-1/media"));
    expect(creates).toHaveLength(3);
    expect(creates[0]!.body).toMatchObject({ is_carousel_item: "true" });
    expect(creates[2]!.body).toEqual({ media_type: "CAROUSEL", children: "c-1,c-2", caption: "Hello from Fanout" });
  });

  it("fails clearly when processing errors out", async () => {
    script([["?fields=status_code", { json: { status_code: "ERROR", status: "Unsupported format" } }]]);
    const error = await instagram
      .publish(context({ media: [media("video", 1)], state: { containerId: "c-1" } }))
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.retryable).toBe(false);
    expect(error.message).toContain("Unsupported format");
  });
});

describe("linkedin", () => {
  it("creates a text post with version headers and escaped commentary", async () => {
    script([["/rest/posts", { status: 201, headers: { "x-restli-id": "urn:li:share:77" } }]]);
    const result = await linkedin.publish(
      context({ text: "We shipped (finally) #launch", channel: { externalId: "urn:li:person:abc", handle: null, meta: {} } }),
    );
    expect(result).toEqual({
      kind: "published",
      externalId: "urn:li:share:77",
      url: "https://www.linkedin.com/feed/update/urn:li:share:77/",
    });
    expect(calls[0]!.headers).toMatchObject({
      authorization: "Bearer token-abc",
      "linkedin-version": "202608",
      "x-restli-protocol-version": "2.0.0",
    });
    expect(calls[0]!.body).toMatchObject({
      author: "urn:li:person:abc",
      commentary: "We shipped \\(finally\\) {hashtag|\\#|launch}",
      visibility: "PUBLIC",
      lifecycleState: "PUBLISHED",
    });
    expect(calls[0]!.body).not.toHaveProperty("content");
  });

  it("uploads images and posts them as multiImage", async () => {
    let n = 0;
    script([
      ["/rest/images?action=initializeUpload", () => ({ json: { value: { uploadUrl: `https://upload.test/${(n += 1)}`, image: `urn:li:image:${n}` } } })],
      ["upload.test", { status: 201 }],
      [/\/rest\/images\/urn/, { json: { status: "AVAILABLE" } }],
      ["/rest/posts", { status: 201, headers: { "x-restli-id": "urn:li:share:78" } }],
    ]);
    await linkedin.publish(context({ media: [media("image", 10), media("image", 20, { altText: "A chart" })] }));
    const post = calls.at(-1)!.body as { content: { multiImage: { images: Array<{ id: string; altText: string }> } } };
    expect(post.content.multiImage.images).toEqual([
      { id: "urn:li:image:1", altText: "" },
      { id: "urn:li:image:2", altText: "A chart" },
    ]);
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(2);
  });

  it("uploads a video in the parts LinkedIn asks for and waits until it is available", async () => {
    script([
      [
        "/rest/videos?action=initializeUpload",
        {
          json: {
            value: {
              video: "urn:li:video:5",
              uploadToken: "",
              uploadInstructions: [
                { uploadUrl: "https://upload.test/p1", firstByte: 0, lastByte: 3 },
                { uploadUrl: "https://upload.test/p2", firstByte: 4, lastByte: 9 },
              ],
            },
          },
        },
      ],
      ["upload.test/p1", { headers: { etag: '"etag-1"' } }],
      ["upload.test/p2", { headers: { etag: '"etag-2"' } }],
      ["/rest/videos?action=finalizeUpload", { json: {} }],
      [/\/rest\/videos\/urn/, { json: { status: "PROCESSING" } }],
    ]);
    const video = media("video", 10);
    const first = await linkedin.publish(context({ media: [video] }));
    expect(video.read).toHaveBeenNthCalledWith(1, 0, 3);
    expect(video.read).toHaveBeenNthCalledWith(2, 4, 9);
    const finalize = calls.find((call) => call.url.includes("finalizeUpload"))!.body as {
      finalizeUploadRequest: { uploadedPartIds: string[] };
    };
    expect(finalize.finalizeUploadRequest.uploadedPartIds).toEqual(["etag-1", "etag-2"]);
    expect(first).toMatchObject({ kind: "in_progress", state: { videoUrn: "urn:li:video:5" } });

    script([
      [/\/rest\/videos\/urn/, { json: { status: "AVAILABLE" } }],
      ["/rest/posts", { status: 201, headers: { "x-restli-id": "urn:li:ugcPost:9" } }],
    ]);
    const second = await linkedin.publish(context({ media: [video], state: { videoUrn: "urn:li:video:5" } }));
    expect(second).toMatchObject({ kind: "published", externalId: "urn:li:ugcPost:9" });
    expect(calls.some((call) => call.url.includes("initializeUpload"))).toBe(false);
  });

  it("asks for a reconnect when there is no refresh token", async () => {
    const error = await linkedin.refresh!({ accessToken: "a", refreshToken: null }).catch((e) => e);
    expect(error.authFailed).toBe(true);
  });
});

describe("x", () => {
  it("posts text", async () => {
    script([["/2/tweets", { status: 201, json: { data: { id: "1850" } } }]]);
    const result = await x.publish(context());
    expect(result).toEqual({ kind: "published", externalId: "1850", url: "https://x.com/fanout/status/1850" });
    expect(calls[0]!.body).toEqual({ text: "Hello from Fanout" });
  });

  it("uploads an image in chunks with the v2 endpoints, then attaches it", async () => {
    script([
      ["/2/media/upload/initialize", { json: { data: { id: "m1" } } }],
      ["/2/media/upload/m1/append", { status: 204 }],
      ["/2/media/upload/m1/finalize", { json: { data: { id: "m1" } } }],
      ["/2/tweets", { status: 201, json: { data: { id: "1851" } } }],
    ]);
    const image = media("image", 5 * 1024 * 1024);
    await x.publish(context({ media: [image] }));
    expect(calls[0]!.body).toEqual({ media_type: "image/jpeg", total_bytes: 5 * 1024 * 1024, media_category: "tweet_image" });
    const appends = calls.filter((call) => call.url.endsWith("/append"));
    expect(appends).toHaveLength(2);
    expect((appends[1]!.body as FormData).get("segment_index")).toBe("1");
    expect(image.read).toHaveBeenNthCalledWith(2, 4 * 1024 * 1024, 5 * 1024 * 1024 - 1);
    expect(calls.at(-1)!.body).toEqual({ text: "Hello from Fanout", media: { media_ids: ["m1"] } });
  });

  it("waits for video processing without posting, then resumes without re-uploading", async () => {
    script([
      ["/2/media/upload/initialize", { json: { data: { id: "v1" } } }],
      ["/append", { status: 204 }],
      ["/finalize", { json: { data: { id: "v1", processing_info: { state: "pending", check_after_secs: 7 } } } }],
    ]);
    const first = await x.publish(context({ media: [media("video", 1000)] }));
    expect(first).toEqual({ kind: "in_progress", state: { mediaIds: ["v1"] }, retryInSeconds: 7 });
    expect(calls.some((call) => call.url.endsWith("/2/tweets"))).toBe(false);
    expect(calls[0]!.body).toMatchObject({ media_category: "tweet_video" });

    script([
      ["command=STATUS&media_id=v1", { json: { data: { id: "v1", processing_info: { state: "succeeded" } } } }],
      ["/2/tweets", { status: 201, json: { data: { id: "1852" } } }],
    ]);
    const second = await x.publish(context({ media: [media("video", 1000)], state: { mediaIds: ["v1"] } }));
    expect(second).toMatchObject({ kind: "published", externalId: "1852" });
    expect(calls.some((call) => call.url.includes("initialize"))).toBe(false);
  });

  it("exchanges the code with PKCE and Basic auth, and keeps the rotated refresh token", async () => {
    script([
      ["/2/oauth2/token", { json: { access_token: "new-access", refresh_token: "new-refresh", expires_in: 7200 } }],
      ["/2/users/me", { json: { data: { id: "42", name: "Fan Out", username: "fanout" } } }],
    ]);
    const accounts = await x.connect({ code: "c0de", redirectUri: "https://app.test/cb", codeVerifier: "verifier" });
    expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from("x-id:x-secret").toString("base64")}`);
    expect(calls[0]!.body).toMatchObject({ grant_type: "authorization_code", code_verifier: "verifier" });
    expect(accounts[0]).toMatchObject({ externalId: "42", handle: "fanout" });
    expect(accounts[0]!.tokens.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 7000 * 1000);

    const refreshed = await x.refresh!({ accessToken: "old", refreshToken: "old-refresh" });
    expect(refreshed).toMatchObject({ accessToken: "new-access", refreshToken: "new-refresh" });
  });

  it("turns a rejected refresh token into a reconnect prompt", async () => {
    script([["/2/oauth2/token", { status: 400, json: { error: "invalid_request", error_description: "Value passed for the token was invalid." } }]]);
    const error = await x.refresh!({ accessToken: "old", refreshToken: "used" }).catch((e) => e);
    expect(error.authFailed).toBe(true);
  });
});

describe("tiktok", () => {
  it("defaults to private posting, uploads, then polls status by publish id", async () => {
    script([
      ["/creator_info/query/", { json: { data: { privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"], comment_disabled: false }, error: { code: "ok" } } }],
      ["/post/publish/video/init/", { json: { data: { publish_id: "pub-1", upload_url: "https://upload.tiktok.test/u" }, error: { code: "ok" } } }],
      ["upload.tiktok.test", { status: 201 }],
      ["/post/publish/status/fetch/", { json: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } } }],
    ]);
    const first = await tiktok.publish(context({ media: [media("video", 1000)] }));
    const init = calls[1]!.body as { post_info: { privacy_level: string; title: string }; source_info: Record<string, unknown> };
    expect(init.post_info.privacy_level).toBe("SELF_ONLY");
    expect(init.source_info).toEqual({ source: "FILE_UPLOAD", video_size: 1000, chunk_size: 1000, total_chunk_count: 1 });
    expect(calls[2]!.headers["content-range"]).toBe("bytes 0-999/1000");
    expect(first).toEqual({ kind: "in_progress", state: { publishId: "pub-1" }, retryInSeconds: 20 });

    script([
      ["/post/publish/status/fetch/", { json: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [7001] }, error: { code: "ok" } } }],
    ]);
    const second = await tiktok.publish(context({ media: [media("video", 1000)], state: { publishId: "pub-1" } }));
    expect(calls).toHaveLength(1);
    expect(second).toEqual({ kind: "published", externalId: "7001", url: "https://www.tiktok.com/@fanout/video/7001" });
  });

  it("honours TIKTOK_DEFAULT_PRIVACY when the account allows it", async () => {
    vi.stubEnv("TIKTOK_DEFAULT_PRIVACY", "PUBLIC_TO_EVERYONE");
    script([
      ["/creator_info/query/", { json: { data: { privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"] }, error: { code: "ok" } } }],
      ["/post/publish/video/init/", { json: { data: { publish_id: "p", upload_url: "https://upload.tiktok.test/u" }, error: { code: "ok" } } }],
      ["upload.tiktok.test", { status: 201 }],
      ["/status/fetch/", { json: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } } }],
    ]);
    await tiktok.publish(context({ media: [media("video", 1000)] }));
    expect((calls[1]!.body as { post_info: { privacy_level: string } }).post_info.privacy_level).toBe("PUBLIC_TO_EVERYONE");
  });

  it("keeps the publish id when the status check fails after a finished upload", async () => {
    script([
      ["/creator_info/query/", { json: { data: { privacy_level_options: ["SELF_ONLY"] }, error: { code: "ok" } } }],
      ["/post/publish/video/init/", { json: { data: { publish_id: "pub-2", upload_url: "https://upload.tiktok.test/u" }, error: { code: "ok" } } }],
      ["upload.tiktok.test", { status: 201 }],
      ["/status/fetch/", { status: 503, json: {} }],
    ]);
    const result = await tiktok.publish(context({ media: [media("video", 1000)] }));
    expect(result).toMatchObject({ kind: "in_progress", state: { publishId: "pub-2" } });
  });

  it("reads errors that arrive in a 200 body", async () => {
    script([["/status/fetch/", { json: { data: {}, error: { code: "access_token_invalid", message: "expired" } } }]]);
    const error = await tiktok.publish(context({ state: { publishId: "p" } })).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.authFailed).toBe(true);
  });

  it("reports a rejected video with TikTok's reason", async () => {
    script([["/status/fetch/", { json: { data: { status: "FAILED", fail_reason: "video_pull_failed" }, error: { code: "ok" } } }]]);
    const error = await tiktok.publish(context({ state: { publishId: "p" } })).catch((e) => e);
    expect(error.message).toContain("video_pull_failed");
  });
});

describe("youtube", () => {
  it("opens a resumable session and uploads in 8 MB chunks", async () => {
    const size = 20 * 1024 * 1024;
    let puts = 0;
    script([
      ["uploadType=resumable", { headers: { location: "https://upload.youtube.test/session" } }],
      ["upload.youtube.test", () => ((puts += 1) < 3 ? { status: 308 } : { json: { id: "yt-123" } })],
    ]);
    const video = media("video", size);
    const result = await youtube.publish(context({ text: "First line\nMore detail", media: [video] }));

    expect(calls[0]!.headers).toMatchObject({ "x-upload-content-length": String(size), "x-upload-content-type": "video/mp4" });
    expect(calls[0]!.body).toMatchObject({
      snippet: { title: "First line", description: "First line\nMore detail" },
      status: { privacyStatus: "public" },
    });
    const ranges = calls.filter((call) => call.method === "PUT").map((call) => call.headers["content-range"]);
    expect(ranges).toEqual([
      `bytes 0-${8 * 1024 * 1024 - 1}/${size}`,
      `bytes ${8 * 1024 * 1024}-${16 * 1024 * 1024 - 1}/${size}`,
      `bytes ${16 * 1024 * 1024}-${size - 1}/${size}`,
    ]);
    expect(result).toEqual({ kind: "published", externalId: "yt-123", url: "https://youtu.be/yt-123" });
  });

  it("keeps the old refresh token because Google does not send a new one", async () => {
    script([["oauth2.googleapis.com/token", { json: { access_token: "fresh", expires_in: 3600 } }]]);
    const tokens = await youtube.refresh!({ accessToken: "stale", refreshToken: "keep-me" });
    expect(tokens).toMatchObject({ accessToken: "fresh", refreshToken: "keep-me" });
  });

  it("explains when the Google account has no channel", async () => {
    script([
      ["oauth2.googleapis.com/token", { json: { access_token: "a", refresh_token: "r", expires_in: 3600 } }],
      ["/youtube/v3/channels", { json: { items: [] } }],
    ]);
    const error = await youtube.connect({ code: "c", redirectUri: "https://app.test/cb", codeVerifier: "" }).catch((e) => e);
    expect(error.message).toContain("no YouTube channel");
  });
});
