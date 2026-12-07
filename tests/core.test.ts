import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isCronAuthorized } from "@/lib/cron-auth";
import { decryptWith, encryptWith, parseKey, pkceChallenge, sha256 } from "@/lib/crypto";
import { byteRanges } from "@/lib/providers/server/media-source";
import { tiktokChunks } from "@/lib/providers/server/tiktok";
import { countChars, hasErrors, validateDraft } from "@/lib/providers/rules";
import { deriveTitle, escapeLinkedIn, xWeightedLength } from "@/lib/providers/text";
import { backoffSeconds } from "@/lib/retry";
import { isUuid, safeNext, slugify } from "@/lib/slug";

const MB = 1024 * 1024;
const jpeg = (size = MB) => ({ mime_type: "image/jpeg", size_bytes: size });
const png = (size = MB) => ({ mime_type: "image/png", size_bytes: size });
const mp4 = (size = 20 * MB) => ({ mime_type: "video/mp4", size_bytes: size });

describe("crypto", () => {
  const key = randomBytes(32);

  it("round-trips a token", () => {
    const sealed = encryptWith(key, "secret-token-å∫ç");
    expect(sealed).not.toContain("secret-token");
    expect(decryptWith(key, sealed)).toBe("secret-token-å∫ç");
  });

  it("uses a fresh nonce every time", () => {
    expect(encryptWith(key, "same")).not.toBe(encryptWith(key, "same"));
  });

  it("rejects tampered ciphertext and the wrong key", () => {
    const sealed = encryptWith(key, "secret");
    const parts = sealed.split(".");
    const flipped = [...parts.slice(0, 3), Buffer.from("other").toString("base64url")].join(".");
    expect(() => decryptWith(key, flipped)).toThrow();
    expect(() => decryptWith(randomBytes(32), sealed)).toThrow();
    expect(() => decryptWith(key, "not-a-payload")).toThrow(/unknown format/);
  });

  it("insists on a 32-byte key", () => {
    expect(() => parseKey(Buffer.from("short").toString("base64"))).toThrow(/32 bytes/);
    expect(parseKey(key.toString("base64"))).toHaveLength(32);
  });

  it("derives the RFC 7636 example challenge", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("X character counting", () => {
  it("counts plain text one for one", () => {
    expect(xWeightedLength("hello world")).toBe(11);
  });
  it("counts every link as 23", () => {
    expect(xWeightedLength("read https://example.com/a/very/long/path/that/goes/on/and/on?x=1")).toBe(5 + 23);
  });
  it("counts emoji and CJK as two", () => {
    expect(xWeightedLength("👍")).toBe(2);
    expect(xWeightedLength("👨‍👩‍👧‍👦")).toBe(2);
    expect(xWeightedLength("日本語")).toBe(6);
  });
  it("feeds the X limit", () => {
    expect(countChars("x", "a".repeat(280))).toBe(280);
    expect(hasErrors(validateDraft("x", { content: "a".repeat(281), media: [] }))).toBe(true);
    expect(hasErrors(validateDraft("x", { content: "a".repeat(280), media: [] }))).toBe(false);
  });
});

describe("LinkedIn escaping", () => {
  it("escapes reserved characters", () => {
    expect(escapeLinkedIn("Save 20% (today) [link] a_b *bold* ~x~ <tag> me@x.com a|b {c} back\\slash")).toBe(
      "Save 20% \\(today\\) \\[link\\] a\\_b \\*bold\\* \\~x\\~ \\<tag\\> me\\@x.com a\\|b \\{c\\} back\\\\slash",
    );
  });
  it("turns hashtags into templates", () => {
    expect(escapeLinkedIn("Launch day #growth #AI2026")).toBe("Launch day {hashtag|\\#|growth} {hashtag|\\#|AI2026}");
  });
  it("keeps underscore hashtags readable and escapes a bare #", () => {
    expect(escapeLinkedIn("#my_tag and # alone")).toBe("\\#my\\_tag and \\# alone");
  });
  it("leaves ordinary text alone", () => {
    expect(escapeLinkedIn("Plain text, with punctuation! And “quotes”.\nNew line.")).toBe(
      "Plain text, with punctuation! And “quotes”.\nNew line.",
    );
  });
});

describe("deriveTitle", () => {
  it("prefers the explicit title", () => {
    expect(deriveTitle("My video", "ignored")).toBe("My video");
  });
  it("falls back to the first non-empty line", () => {
    expect(deriveTitle(null, "\n\n  First line  \nSecond")).toBe("First line");
  });
  it("truncates to the limit", () => {
    const title = deriveTitle(null, "x".repeat(150), 100);
    expect(Array.from(title)).toHaveLength(100);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("platform rules", () => {
  const errors = (provider: Parameters<typeof validateDraft>[0], draft: Parameters<typeof validateDraft>[1]) =>
    validateDraft(provider, draft)
      .filter((issue) => issue.level === "error")
      .map((issue) => issue.message);

  it("facebook: needs content, no mixing, one video", () => {
    expect(errors("facebook", { content: "", media: [] })).toHaveLength(1);
    expect(errors("facebook", { content: "hi", media: [] })).toEqual([]);
    expect(errors("facebook", { content: "", media: [jpeg(), png()] })).toEqual([]);
    expect(errors("facebook", { content: "hi", media: [jpeg(), mp4()] })).toHaveLength(1);
    expect(errors("facebook", { content: "hi", media: [mp4(), mp4()] })).toHaveLength(1);
  });

  it("instagram: needs media, JPEG only, ten items", () => {
    expect(errors("instagram", { content: "caption", media: [] })).toHaveLength(1);
    expect(errors("instagram", { content: "caption", media: [jpeg()] })).toEqual([]);
    expect(errors("instagram", { content: "caption", media: [png()] })).toHaveLength(1);
    expect(errors("instagram", { content: "caption", media: [jpeg(), mp4()] })).toEqual([]);
    expect(errors("instagram", { content: "", media: Array.from({ length: 11 }, () => jpeg()) })).toHaveLength(1);
    expect(errors("instagram", { content: "x".repeat(2201), media: [jpeg()] })).toHaveLength(1);
  });

  it("linkedin: 3000 characters, no WebP, no mixing", () => {
    expect(errors("linkedin", { content: "x".repeat(3000), media: [] })).toEqual([]);
    expect(errors("linkedin", { content: "x".repeat(3001), media: [] })).toHaveLength(1);
    expect(errors("linkedin", { content: "hi", media: [{ mime_type: "image/webp", size_bytes: MB }] })).toHaveLength(1);
    expect(errors("linkedin", { content: "hi", media: [png(), mp4()] })).toHaveLength(1);
  });

  it("x: four images or one video", () => {
    expect(errors("x", { content: "hi", media: [jpeg(), jpeg(), jpeg(), jpeg()] })).toEqual([]);
    expect(errors("x", { content: "hi", media: Array.from({ length: 5 }, () => jpeg()) })).toHaveLength(1);
    expect(errors("x", { content: "hi", media: [jpeg(6 * MB)] })).toHaveLength(1);
    expect(errors("x", { content: "", media: [mp4()] })).toEqual([]);
  });

  it("tiktok and youtube: exactly one video", () => {
    expect(errors("tiktok", { content: "hi", media: [] })).toHaveLength(1);
    expect(errors("tiktok", { content: "hi", media: [mp4()] })).toEqual([]);
    expect(errors("tiktok", { content: "hi", media: [mp4(), jpeg()] })).toHaveLength(1);
    expect(errors("youtube", { content: "hi", media: [mp4()] })).toEqual([]);
    expect(errors("youtube", { content: "", title: "", media: [mp4()] })).toHaveLength(1);
    expect(errors("youtube", { content: "", title: "A title", media: [mp4()] })).toEqual([]);
    expect(errors("youtube", { content: "a <b> c", media: [mp4()] })).toHaveLength(1);
  });

  it("rejects attachments that are not images or video", () => {
    expect(errors("facebook", { content: "hi", media: [{ mime_type: "application/pdf", size_bytes: MB }] })).toHaveLength(1);
  });
});

describe("chunk maths", () => {
  it("splits byte ranges inclusively with no gaps", () => {
    expect(byteRanges(10, 4)).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
      { start: 8, end: 9 },
    ]);
    expect(byteRanges(8, 4)).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
    ]);
  });

  it("sends small TikTok videos as one chunk", () => {
    const { chunkSize, ranges } = tiktokChunks(30 * MB);
    expect(chunkSize).toBe(30 * MB);
    expect(ranges).toEqual([{ start: 0, end: 30 * MB - 1 }]);
  });

  it("lets the last TikTok chunk absorb the remainder", () => {
    const size = 105 * MB + 123;
    const { chunkSize, ranges } = tiktokChunks(size);
    expect(chunkSize).toBe(10 * MB);
    expect(ranges).toHaveLength(Math.floor(size / chunkSize));
    expect(ranges[0]).toEqual({ start: 0, end: 10 * MB - 1 });
    expect(ranges.at(-1)).toEqual({ start: 90 * MB, end: size - 1 });
    // Contiguous cover of the whole file.
    for (let index = 1; index < ranges.length; index += 1) {
      expect(ranges[index]!.start).toBe(ranges[index - 1]!.end + 1);
    }
  });
});

describe("helpers", () => {
  it("backs off further each time", () => {
    expect(backoffSeconds(1)).toBeLessThan(backoffSeconds(2));
    expect(backoffSeconds(2)).toBeLessThan(backoffSeconds(3));
  });

  it("slugifies names into the pattern the database enforces", () => {
    const pattern = /^[a-z0-9][a-z0-9-]{1,48}$/;
    for (const name of ["Acme Co.", "  Ünïcødé Brand  ", "A", "日本", "x".repeat(120), "--weird--name--", "Café & Bar #2"]) {
      expect(slugify(name)).toMatch(pattern);
    }
    expect(slugify("Acme Co.")).toBe("acme-co");
  });

  it("only allows same-site redirects", () => {
    expect(safeNext("/w/acme")).toBe("/w/acme");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext(null, "/home")).toBe("/home");
  });

  it("recognises uuids", () => {
    expect(isUuid("3f2b1c9e-8a4d-4e7b-9c1a-0d2e4f6a8b1c")).toBe(true);
    expect(isUuid("3f2b1c9e")).toBe(false);
  });
});

describe("publish endpoint authorization", () => {
  const envSecret = "env-secret-0123456789abcdef";
  const dbSecret = "db-secret-fedcba9876543210";
  const fromDb = async () => dbSecret;
  const noDb = async () => null;

  it("accepts the environment secret without touching the database", async () => {
    let lookups = 0;
    const counting = async () => {
      lookups += 1;
      return dbSecret;
    };
    expect(await isCronAuthorized(`Bearer ${envSecret}`, envSecret, counting)).toBe(true);
    expect(lookups).toBe(0);
  });

  it("accepts the database-held secret, with or without an environment secret", async () => {
    expect(await isCronAuthorized(`Bearer ${dbSecret}`, envSecret, fromDb)).toBe(true);
    expect(await isCronAuthorized(`Bearer ${dbSecret}`, undefined, fromDb)).toBe(true);
  });

  it("rejects wrong, missing and malformed credentials", async () => {
    expect(await isCronAuthorized(null, envSecret, fromDb)).toBe(false);
    expect(await isCronAuthorized("", envSecret, fromDb)).toBe(false);
    expect(await isCronAuthorized(`Bearer ${envSecret}x`, envSecret, fromDb)).toBe(false);
    expect(await isCronAuthorized(`Basic ${envSecret}`, envSecret, fromDb)).toBe(false);
    expect(await isCronAuthorized(envSecret, envSecret, fromDb)).toBe(false);
    expect(await isCronAuthorized("Bearer short", "short", fromDb)).toBe(false);
  });

  it("fails closed when nothing is configured or the lookup breaks", async () => {
    expect(await isCronAuthorized("Bearer anything-long-enough-000", undefined, noDb)).toBe(false);
    expect(await isCronAuthorized("Bearer undefined-undefined-0", undefined, noDb)).toBe(false);
    const broken = async () => {
      throw new Error("database unreachable");
    };
    expect(await isCronAuthorized(`Bearer ${dbSecret}`, undefined, broken)).toBe(false);
  });
});
