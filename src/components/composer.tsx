"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { newUploadPathAction, registerMediaAction, savePostAction, setAltTextAction } from "@/app/w/[slug]/actions";
import { ProviderTag, StatusBadge } from "@/components/badges";
import { ACCEPTED_TYPES, formatBytes } from "@/lib/media";
import { PROVIDERS, countChars, mediaKind, validateDraft, type Issue, type ProviderId } from "@/lib/providers/rules";
import { createClient } from "@/lib/supabase/browser";
import type { ChannelStatus } from "@/lib/types";

export interface ComposerChannel {
  id: string;
  provider: ProviderId;
  name: string;
  handle: string | null;
  status: ChannelStatus;
}

export interface ComposerMedia {
  id: string;
  mimeType: string;
  size: number;
  previewUrl: string | null;
  altText: string;
}

export interface ComposerInitial {
  postId: string | null;
  title: string;
  content: string;
  channelIds: string[];
  overrides: Record<string, string>;
  media: ComposerMedia[];
  scheduledAt: string | null;
  /** YYYY-MM-DD picked on the calendar. */
  presetDate: string | null;
}

function toLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function Composer({
  slug,
  channels,
  initial,
  maxUploadBytes,
}: {
  slug: string;
  channels: ComposerChannel[];
  initial: ComposerInitial;
  maxUploadBytes: number;
}) {
  const [title, setTitle] = useState(initial.title);
  const [content, setContent] = useState(initial.content);
  const [selected, setSelected] = useState<string[]>(initial.channelIds);
  const [customize, setCustomize] = useState(Object.keys(initial.overrides).length > 0);
  const [overrides, setOverrides] = useState<Record<string, string>>(initial.overrides);
  const [media, setMedia] = useState<ComposerMedia[]>(initial.media);
  const [when, setWhen] = useState("");
  const [uploading, setUploading] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);

  // Local time values are filled in after mount so server and browser agree on the first render.
  useEffect(() => {
    if (initial.scheduledAt) setWhen(toLocalInput(new Date(initial.scheduledAt)));
    else if (initial.presetDate) setWhen(`${initial.presetDate}T09:00`);
  }, [initial.scheduledAt, initial.presetDate]);

  const selectedChannels = channels.filter((channel) => selected.includes(channel.id));
  const draftMedia = useMemo(() => media.map((item) => ({ mime_type: item.mimeType, size_bytes: item.size })), [media]);
  const textFor = (channelId: string) => (customize ? (overrides[channelId] ?? content) : content);

  const checks = selectedChannels.map((channel) => ({
    channel,
    issues: validateDraft(channel.provider, { content: textFor(channel.id), title, media: draftMedia }) as Issue[],
  }));
  const blocking = checks.some((check) => check.issues.some((issue) => issue.level === "error"));
  const providersInUse = [...new Set(selectedChannels.map((channel) => channel.provider))];
  const needsTitle = providersInUse.includes("youtube");

  function toggleChannel(id: string) {
    setSelected((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
  }

  async function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const problems: string[] = [];
    const supabase = createClient();

    for (const file of Array.from(files)) {
      if (!ACCEPTED_TYPES.includes(file.type)) {
        problems.push(`${file.name}: this file type is not supported.`);
        continue;
      }
      if (file.size > maxUploadBytes) {
        problems.push(`${file.name}: larger than the ${formatBytes(maxUploadBytes)} upload limit.`);
        continue;
      }
      setUploading((count) => count + 1);
      try {
        const path = await newUploadPathAction(slug, file.type);
        const upload = await supabase.storage.from("media").upload(path, file, { contentType: file.type, upsert: false });
        if (upload.error) throw new Error(upload.error.message);
        const registered = await registerMediaAction(slug, { path, mimeType: file.type, size: file.size });
        if (!registered.ok) throw new Error(registered.error);
        setMedia((current) => [
          ...current,
          { id: registered.id, mimeType: file.type, size: file.size, previewUrl: URL.createObjectURL(file), altText: "" },
        ]);
      } catch (error) {
        problems.push(`${file.name}: ${error instanceof Error ? error.message : "upload failed"}`);
      } finally {
        setUploading((count) => count - 1);
      }
    }
    setErrors(problems);
    if (fileInput.current) fileInput.current.value = "";
  }

  function moveMedia(index: number, direction: -1 | 1) {
    setMedia((current) => {
      const next = [...current];
      const target = index + direction;
      const item = next[index];
      const other = next[target];
      if (!item || !other) return current;
      next[index] = other;
      next[target] = item;
      return next;
    });
  }

  function submit(mode: "draft" | "schedule" | "now") {
    setErrors([]);
    if (mode === "schedule" && !when) {
      setErrors(["Pick a date and time to schedule this post."]);
      return;
    }
    if (mode === "now" && !window.confirm(`Publish to ${selectedChannels.length} channel(s) right now?`)) return;

    const activeOverrides: Record<string, string> = {};
    if (customize) {
      for (const channel of selectedChannels) {
        const value = overrides[channel.id];
        if (value !== undefined && value !== content) activeOverrides[channel.id] = value;
      }
    }

    startTransition(async () => {
      const result = await savePostAction(slug, initial.postId, {
        title: title || null,
        content,
        mediaIds: media.map((item) => item.id),
        channelIds: selected,
        overrides: activeOverrides,
        mode,
        scheduledAt: when ? new Date(when).toISOString() : null,
      });
      // On success the action redirects, so a return value always means it failed.
      if (result && !result.ok) setErrors(result.errors);
    });
  }

  const busy = pending || uploading > 0;

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="space-y-5">
        <div>
          <label className="label" htmlFor="content">
            Post
          </label>
          <textarea
            id="content"
            className="input min-h-48 resize-y text-base leading-relaxed"
            placeholder="What do you want to say?"
            value={content}
            onChange={(event) => setContent(event.target.value)}
          />
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-muted">
            {providersInUse.length === 0 ? <span>Pick channels to see each platform&apos;s limits.</span> : null}
            {!customize
              ? providersInUse.map((provider) => {
                  const used = countChars(provider, content.trim());
                  const max = PROVIDERS[provider].maxChars;
                  return (
                    <span key={provider} className={used > max ? "font-semibold text-bad" : ""}>
                      {PROVIDERS[provider].label} {used}/{max}
                    </span>
                  );
                })
              : null}
          </div>
        </div>

        {needsTitle ? (
          <div>
            <label className="label" htmlFor="title">
              Video title (YouTube)
            </label>
            <input
              id="title"
              className="input"
              maxLength={100}
              placeholder="Defaults to the first line of the post"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
        ) : null}

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="label mb-0">Media</span>
            <button type="button" className="btn btn-sm" onClick={() => fileInput.current?.click()} disabled={uploading > 0}>
              {uploading > 0 ? `Uploading ${uploading}…` : "Add images or video"}
            </button>
            <input
              ref={fileInput}
              type="file"
              className="hidden"
              multiple
              accept={ACCEPTED_TYPES.join(",")}
              onChange={(event) => void addFiles(event.target.files)}
            />
          </div>
          {media.length === 0 ? (
            <p className="card border-dashed px-4 py-6 text-center text-sm text-muted">
              No media attached. Up to {formatBytes(maxUploadBytes)} per file.
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {media.map((item, index) => (
                <li key={item.id} className="card overflow-hidden">
                  <div className="flex h-36 items-center justify-center bg-wash">
                    {item.previewUrl && mediaKind(item.mimeType) === "image" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.previewUrl} alt={item.altText} className="h-full w-full object-cover" />
                    ) : item.previewUrl ? (
                      <video src={item.previewUrl} className="h-full w-full object-cover" muted controls preload="metadata" />
                    ) : (
                      <span className="eyebrow">{mediaKind(item.mimeType)}</span>
                    )}
                  </div>
                  <div className="space-y-2 p-2">
                    {mediaKind(item.mimeType) === "image" ? (
                      <input
                        className="input px-2 py-1 text-xs"
                        placeholder="Alt text (describe the image)"
                        aria-label={`Alt text for image ${index + 1}`}
                        defaultValue={item.altText}
                        maxLength={1000}
                        onBlur={(event) => {
                          const altText = event.target.value;
                          setMedia((current) => current.map((entry) => (entry.id === item.id ? { ...entry, altText } : entry)));
                          void setAltTextAction(slug, item.id, altText);
                        }}
                      />
                    ) : null}
                    <div className="flex items-center gap-1 font-mono text-[11px] text-muted">
                      <span className="mr-auto">
                        {item.mimeType.split("/")[1]} · {formatBytes(item.size)}
                      </span>
                      <button type="button" className="btn btn-sm" onClick={() => moveMedia(index, -1)} disabled={index === 0} aria-label="Move earlier">
                        ←
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => moveMedia(index, 1)}
                        disabled={index === media.length - 1}
                        aria-label="Move later"
                      >
                        →
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => setMedia((current) => current.filter((entry) => entry.id !== item.id))}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {selectedChannels.length > 1 || customize ? (
          <div>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={customize} onChange={(event) => setCustomize(event.target.checked)} />
              Write a different version for each channel
            </label>
            {customize ? (
              <div className="mt-3 space-y-4">
                {selectedChannels.map((channel) => {
                  const value = overrides[channel.id] ?? content;
                  const used = countChars(channel.provider, value.trim());
                  const max = PROVIDERS[channel.provider].maxChars;
                  return (
                    <div key={channel.id}>
                      <label className="mb-1 flex items-center gap-2 text-sm" htmlFor={`override-${channel.id}`}>
                        <ProviderTag provider={channel.provider} />
                        <span className="font-medium">{channel.name}</span>
                        <span className={`ml-auto font-mono text-xs ${used > max ? "font-semibold text-bad" : "text-muted"}`}>
                          {used}/{max}
                        </span>
                      </label>
                      <textarea
                        id={`override-${channel.id}`}
                        className="input min-h-28 resize-y"
                        value={value}
                        onChange={(event) => setOverrides((current) => ({ ...current, [channel.id]: event.target.value }))}
                      />
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <aside className="space-y-6">
        <section>
          <h2 className="label">Channels</h2>
          {channels.length === 0 ? (
            <p className="card px-3 py-4 text-sm text-muted">
              No channels yet.{" "}
              <Link className="text-ink underline" href={`/w/${slug}/channels`}>
                Connect one
              </Link>{" "}
              to publish.
            </p>
          ) : (
            <ul className="card divide-y divide-line">
              {channels.map((channel) => {
                const usable = channel.status === "active";
                return (
                  <li key={channel.id}>
                    <label className={`flex items-center gap-2 px-3 py-2 text-sm ${usable ? "cursor-pointer" : "opacity-60"}`}>
                      <input
                        type="checkbox"
                        checked={selected.includes(channel.id)}
                        disabled={!usable && !selected.includes(channel.id)}
                        onChange={() => toggleChannel(channel.id)}
                      />
                      <ProviderTag provider={channel.provider} />
                      <span className="min-w-0 flex-1 truncate">{channel.name}</span>
                      {usable ? null : <StatusBadge status={channel.status} />}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section>
          <label className="label" htmlFor="when">
            Publish time (your local time)
          </label>
          <input id="when" type="datetime-local" className="input" value={when} onChange={(event) => setWhen(event.target.value)} />
        </section>

        {checks.some((check) => check.issues.length > 0) ? (
          <section aria-live="polite">
            <h2 className="label">Checks</h2>
            <ul className="space-y-2">
              {checks
                .filter((check) => check.issues.length > 0)
                .map((check) => (
                  <li key={check.channel.id} className="card px-3 py-2 text-sm">
                    <p className="mb-1 flex items-center gap-2 font-medium">
                      <ProviderTag provider={check.channel.provider} />
                      {check.channel.name}
                    </p>
                    <ul className="space-y-1">
                      {check.issues.map((issue) => (
                        <li key={issue.message} className={issue.level === "error" ? "text-bad" : "text-warn"}>
                          {issue.message}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
            </ul>
          </section>
        ) : null}

        {errors.length > 0 ? (
          <div className="notice notice-bad" role="alert">
            <ul className="space-y-1">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="space-y-2">
          <button
            type="button"
            className="btn btn-primary w-full"
            disabled={busy || blocking || selected.length === 0}
            onClick={() => submit("schedule")}
          >
            {pending ? "Saving…" : "Schedule"}
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn" disabled={busy || blocking || selected.length === 0} onClick={() => submit("now")}>
              Publish now
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => submit("draft")}>
              Save draft
            </button>
          </div>
          {blocking ? <p className="text-xs text-muted">Fix the items under Checks to schedule or publish.</p> : null}
        </div>
      </aside>
    </div>
  );
}
