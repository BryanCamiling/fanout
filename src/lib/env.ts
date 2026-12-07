// Central place for environment access. Values are read lazily so that
// `next build` works without a full .env, and missing values fail with a
// clear message at the moment they are needed.

function optional(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : undefined;
}

function required(name: string, ...fallbacks: string[]): string {
  for (const key of [name, ...fallbacks]) {
    const value = optional(key);
    if (value) return value;
  }
  throw new Error(`Missing environment variable ${name}. See .env.example.`);
}

export type AppMode = "selfhost" | "agency" | "saas";

export const publicEnv = {
  // These two must be referenced literally so Next.js can inline them in the browser bundle.
  get supabaseUrl(): string {
    const value = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!value) throw new Error("Missing environment variable NEXT_PUBLIC_SUPABASE_URL. See .env.example.");
    return value;
  },
  get supabaseKey(): string {
    const value =
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!value) {
      throw new Error("Missing environment variable NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY. See .env.example.");
    }
    return value;
  },
};

export const serverEnv = {
  get supabaseSecretKey() {
    return required("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY");
  },
  get appUrl() {
    return required("APP_URL").replace(/\/+$/, "");
  },
  get appMode(): AppMode {
    const raw = (optional("APP_MODE") ?? "selfhost").toLowerCase();
    if (raw === "selfhost" || raw === "agency" || raw === "saas") return raw;
    throw new Error(`APP_MODE must be selfhost, agency or saas (got "${raw}").`);
  },
  get tokenEncryptionKey() {
    return required("TOKEN_ENCRYPTION_KEY");
  },
  /** Optional. The Supabase pg_cron job authenticates with a database-held secret instead. */
  get cronSecret() {
    return optional("CRON_SECRET");
  },

  meta: {
    get appId() {
      return optional("META_APP_ID");
    },
    get appSecret() {
      return optional("META_APP_SECRET");
    },
    get graphVersion() {
      return optional("META_GRAPH_VERSION") ?? "v26.0";
    },
  },
  linkedin: {
    get clientId() {
      return optional("LINKEDIN_CLIENT_ID");
    },
    get clientSecret() {
      return optional("LINKEDIN_CLIENT_SECRET");
    },
    get apiVersion() {
      return optional("LINKEDIN_API_VERSION") ?? "202608";
    },
    get organizations() {
      return optional("LINKEDIN_ENABLE_ORGANIZATIONS") === "true";
    },
  },
  x: {
    get clientId() {
      return optional("X_CLIENT_ID");
    },
    get clientSecret() {
      return optional("X_CLIENT_SECRET");
    },
  },
  tiktok: {
    get clientKey() {
      return optional("TIKTOK_CLIENT_KEY");
    },
    get clientSecret() {
      return optional("TIKTOK_CLIENT_SECRET");
    },
    get defaultPrivacy() {
      return optional("TIKTOK_DEFAULT_PRIVACY") ?? "SELF_ONLY";
    },
  },
  google: {
    get clientId() {
      return optional("GOOGLE_CLIENT_ID");
    },
    get clientSecret() {
      return optional("GOOGLE_CLIENT_SECRET");
    },
    get youtubePrivacy() {
      const raw = optional("YOUTUBE_DEFAULT_PRIVACY") ?? "public";
      return raw === "private" || raw === "unlisted" ? raw : "public";
    },
  },
};
