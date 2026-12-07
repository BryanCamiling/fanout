// Provider metadata and content rules. No server imports here: the composer
// runs these checks live in the browser and the server runs them again on save.
import { xWeightedLength } from "@/lib/providers/text";

export const PROVIDER_IDS = ["facebook", "instagram", "linkedin", "x", "tiktok", "youtube"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  /** Short tag shown on chips. Plain text, not a logo. */
  tag: string;
  maxChars: number;
  accountNoun: string;
  blurb: string;
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  facebook: {
    id: "facebook",
    label: "Facebook",
    tag: "FB",
    maxChars: 63206,
    accountNoun: "Pages",
    blurb: "Posts to the Pages you manage. Text, photos or one video.",
  },
  instagram: {
    id: "instagram",
    label: "Instagram",
    tag: "IG",
    maxChars: 2200,
    accountNoun: "professional accounts",
    blurb: "Business or Creator accounts linked to a Facebook Page. Media is required.",
  },
  linkedin: {
    id: "linkedin",
    label: "LinkedIn",
    tag: "IN",
    maxChars: 3000,
    accountNoun: "profiles and pages",
    blurb: "Your profile, plus company pages when organization access is approved.",
  },
  x: {
    id: "x",
    label: "X",
    tag: "X",
    maxChars: 280,
    accountNoun: "accounts",
    blurb: "Text with up to four images or one video.",
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    tag: "TT",
    maxChars: 2200,
    accountNoun: "accounts",
    blurb: "One video per post. Unaudited apps can only post privately.",
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    tag: "YT",
    maxChars: 5000,
    accountNoun: "channels",
    blurb: "One video per post. The first line becomes the title unless you set one.",
  },
};

export interface DraftMedia {
  mime_type: string;
  size_bytes: number;
}

export interface Draft {
  content: string;
  title?: string | null;
  media: DraftMedia[];
}

export interface Issue {
  level: "error" | "warning";
  message: string;
}

export function mediaKind(mime: string): "image" | "video" | "other" {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return "other";
}

export function countChars(provider: ProviderId, text: string): number {
  if (provider === "x") return xWeightedLength(text);
  return Array.from(text.normalize("NFC")).length;
}

const MB = 1024 * 1024;

export function validateDraft(provider: ProviderId, draft: Draft): Issue[] {
  const info = PROVIDERS[provider];
  const issues: Issue[] = [];
  const error = (message: string) => issues.push({ level: "error", message });
  const warning = (message: string) => issues.push({ level: "warning", message });

  const text = draft.content.trim();
  const images = draft.media.filter((m) => mediaKind(m.mime_type) === "image");
  const videos = draft.media.filter((m) => mediaKind(m.mime_type) === "video");
  const others = draft.media.filter((m) => mediaKind(m.mime_type) === "other");

  if (others.length > 0) error("Only images and videos can be attached.");

  const length = countChars(provider, text);
  if (length > info.maxChars) {
    error(`Text is ${length} characters. ${info.label} allows ${info.maxChars}.`);
  }

  switch (provider) {
    case "facebook": {
      if (!text && draft.media.length === 0) error("Add text or media.");
      if (videos.length > 1) error("Facebook takes one video per post.");
      if (videos.length > 0 && images.length > 0) error("Facebook posts cannot mix photos and video.");
      if (images.length > 10) error("Facebook allows up to 10 photos per post here.");
      break;
    }
    case "instagram": {
      if (draft.media.length === 0) error("Instagram needs at least one image or video.");
      if (draft.media.length > 10) error("Instagram carousels hold up to 10 items.");
      if (images.some((m) => m.mime_type !== "image/jpeg")) {
        error("Instagram only accepts JPEG images through its API.");
      }
      if (images.some((m) => m.size_bytes > 8 * MB)) error("Instagram images must be under 8 MB.");
      break;
    }
    case "linkedin": {
      if (!text && draft.media.length === 0) error("Add text or media.");
      if (videos.length > 1) error("LinkedIn takes one video per post.");
      if (videos.length > 0 && images.length > 0) error("LinkedIn posts cannot mix images and video.");
      if (images.length > 20) error("LinkedIn allows up to 20 images per post.");
      if (images.some((m) => m.mime_type === "image/webp")) error("LinkedIn does not accept WebP images.");
      break;
    }
    case "x": {
      if (!text && draft.media.length === 0) error("Add text or media.");
      if (videos.length > 1) error("X takes one video per post.");
      if (videos.length > 0 && images.length > 0) error("Mixing images and video on X is not supported here.");
      if (images.length > 4) error("X allows up to 4 images per post.");
      if (images.some((m) => m.mime_type !== "image/gif" && m.size_bytes > 5 * MB)) {
        error("X images must be under 5 MB.");
      }
      break;
    }
    case "tiktok": {
      if (videos.length !== 1 || images.length > 0) error("TikTok needs exactly one video and no images.");
      if (videos.some((m) => m.mime_type !== "video/mp4" && m.mime_type !== "video/quicktime" && m.mime_type !== "video/webm")) {
        error("TikTok accepts MP4, MOV or WebM video.");
      }
      break;
    }
    case "youtube": {
      if (videos.length !== 1 || images.length > 0) error("YouTube needs exactly one video and no images.");
      if (!(draft.title ?? "").trim() && !text) error("YouTube needs a title. Add a title or some text.");
      if (Array.from((draft.title ?? "").trim()).length > 100) error("YouTube titles are limited to 100 characters.");
      if (/[<>]/.test(`${draft.title ?? ""}${text}`)) {
        error("YouTube titles and descriptions cannot contain < or >.");
      }
      break;
    }
  }

  if (provider !== "tiktok" && provider !== "youtube" && videos.some((m) => m.size_bytes > 200 * MB)) {
    warning("Large videos can exceed the time a serverless run has to upload them. Under 200 MB is safest.");
  }

  return issues;
}

export function hasErrors(issues: Issue[]): boolean {
  return issues.some((issue) => issue.level === "error");
}
