import "server-only";
import { cookies } from "next/headers";
import { decrypt, encrypt } from "@/lib/crypto";
import type { ProviderId } from "@/lib/providers/rules";

const COOKIE = "fanout_oauth";
const MAX_AGE_SECONDS = 600;

export interface OAuthState {
  state: string;
  provider: ProviderId;
  workspaceId: string;
  workspaceSlug: string;
  userId: string;
  codeVerifier: string;
  createdAt: number;
}

/** Stores the pending OAuth handshake in an encrypted, httpOnly cookie. */
export async function saveOAuthState(value: OAuthState): Promise<void> {
  const store = await cookies();
  store.set(COOKIE, encrypt(JSON.stringify(value)), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/oauth",
    maxAge: MAX_AGE_SECONDS,
  });
}

/** Reads and clears the pending handshake. Returns null when missing, expired or tampered with. */
export async function consumeOAuthState(): Promise<OAuthState | null> {
  const store = await cookies();
  const raw = store.get(COOKIE)?.value;
  store.delete({ name: COOKIE, path: "/api/oauth" });
  if (!raw) return null;
  try {
    const value = JSON.parse(decrypt(raw)) as OAuthState;
    if (Date.now() - value.createdAt > MAX_AGE_SECONDS * 1000) return null;
    return value;
  } catch {
    return null;
  }
}
