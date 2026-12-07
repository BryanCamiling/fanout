import { mediaKind } from "@/lib/providers/rules";
import { RetryableError } from "@/lib/providers/server/http";
import type { MediaItem } from "@/lib/providers/server/types";

export interface MediaDescriptor {
  id: string;
  mimeType: string;
  size: number;
  url: string;
  altText: string | null;
}

/**
 * Wraps a signed storage URL. Chunked uploaders call read(start, end) so a
 * large video is never held in memory in one piece.
 */
export function createMediaItem(descriptor: MediaDescriptor): MediaItem {
  const kind = mediaKind(descriptor.mimeType);
  if (kind === "other") {
    throw new Error(`Unsupported media type ${descriptor.mimeType}`);
  }

  async function read(start?: number, end?: number): Promise<Buffer> {
    const ranged = start !== undefined && end !== undefined;
    let buffer: Buffer;
    let status: number;
    try {
      const response = await fetch(descriptor.url, {
        headers: ranged ? { Range: `bytes=${start}-${end}` } : undefined,
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        throw new Error(`storage answered ${response.status}`);
      }
      status = response.status;
      buffer = Buffer.from(await response.arrayBuffer());
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new RetryableError(`Could not read media ${descriptor.id} from storage: ${reason}`);
    }
    // A server that ignores Range answers 200 with the full file.
    if (ranged && status === 200) {
      return buffer.subarray(start, end + 1);
    }
    return buffer;
  }

  return { ...descriptor, kind, read };
}

/** Splits [0, size) into inclusive byte ranges of at most chunkSize bytes. */
export function byteRanges(size: number, chunkSize: number): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < size; start += chunkSize) {
    ranges.push({ start, end: Math.min(start + chunkSize, size) - 1 });
  }
  return ranges;
}
