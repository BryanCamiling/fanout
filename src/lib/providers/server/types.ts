import type { ProviderId } from "@/lib/providers/rules";

export interface Tokens {
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: Date | null;
}

export interface ConnectedAccount {
  externalId: string;
  name: string;
  handle?: string | null;
  avatarUrl?: string | null;
  scopes: string[];
  meta?: Record<string, unknown>;
  tokens: Tokens;
}

export interface MediaItem {
  id: string;
  kind: "image" | "video";
  mimeType: string;
  size: number;
  /** Short-lived signed URL the platform (or we) can download from. */
  url: string;
  altText: string | null;
  /** Reads a byte range (end is inclusive). Omit both to read the whole file. */
  read(start?: number, end?: number): Promise<Buffer>;
}

export interface PublishContext {
  text: string;
  title: string | null;
  media: MediaItem[];
  channel: {
    externalId: string;
    handle: string | null;
    meta: Record<string, unknown>;
  };
  tokens: Tokens;
  /** Whatever the provider returned from a previous in-progress attempt. */
  state: Record<string, unknown>;
}

export type PublishResult =
  | { kind: "published"; externalId: string; url: string | null }
  | { kind: "in_progress"; state: Record<string, unknown>; retryInSeconds: number };

export interface ServerProvider {
  id: ProviderId;
  isConfigured(): boolean;
  authUrl(params: { state: string; redirectUri: string; codeChallenge: string }): string;
  /** Exchanges the OAuth code and returns every account the user granted. */
  connect(params: { code: string; redirectUri: string; codeVerifier: string }): Promise<ConnectedAccount[]>;
  refresh?(tokens: Tokens): Promise<Tokens>;
  publish(ctx: PublishContext): Promise<PublishResult>;
}
