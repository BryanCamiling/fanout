// Text helpers that are safe to run in the browser and on the server.

const URL_PATTERN = /https?:\/\/[^\s]+/g;
const X_URL_WEIGHT = 23;

function codePointWeight(codePoint: number): number {
  // Ranges X counts as one character; everything else counts as two.
  if (
    codePoint <= 4351 ||
    (codePoint >= 8192 && codePoint <= 8205) ||
    (codePoint >= 8208 && codePoint <= 8223) ||
    (codePoint >= 8242 && codePoint <= 8247)
  ) {
    return 1;
  }
  return 2;
}

const EMOJI = /\p{Extended_Pictographic}/u;

/**
 * Approximates X's weighted character count: links count as 23, emoji and
 * CJK characters count as 2, most other characters count as 1.
 */
export function xWeightedLength(text: string): number {
  const normalized = text.normalize("NFC");
  const urls = normalized.match(URL_PATTERN) ?? [];
  const withoutUrls = normalized.replace(URL_PATTERN, "");
  let total = urls.length * X_URL_WEIGHT;

  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const { segment } of segmenter.segment(withoutUrls)) {
    if (EMOJI.test(segment)) {
      total += 2;
      continue;
    }
    for (const char of segment) {
      total += codePointWeight(char.codePointAt(0) ?? 0);
    }
  }
  return total;
}

const LINKEDIN_RESERVED = /[|{}@[\]()<>#\\*_~]/;

/**
 * LinkedIn's Posts API reads `commentary` as "little text format". Reserved
 * characters must be escaped or the post is rejected, and hashtags use a
 * template so they still link.
 */
export function escapeLinkedIn(text: string): string {
  return text.replace(
    /#([\p{L}\p{N}_]+)|[|{}@[\]()<>#\\*_~]/gu,
    (match: string, tag: string | undefined) => {
      if (tag === undefined) return `\\${match}`;
      if (tag.includes("_")) return `\\#${tag.replace(/_/g, "\\_")}`;
      return `{hashtag|\\#|${tag}}`;
    },
  );
}

export function hasLinkedInReserved(text: string): boolean {
  return LINKEDIN_RESERVED.test(text);
}

/** First non-empty line, trimmed to a platform title limit. */
export function deriveTitle(title: string | null | undefined, content: string, max = 100): string {
  const source = (title ?? "").trim() || content.split("\n").find((line) => line.trim() !== "")?.trim() || "";
  const chars = Array.from(source);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : source;
}
