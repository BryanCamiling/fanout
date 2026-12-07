"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ProviderTag } from "@/components/badges";
import type { ProviderId } from "@/lib/providers/rules";
import type { PostStatus } from "@/lib/types";

export interface CalendarPost {
  id: string;
  text: string;
  status: PostStatus;
  scheduledAt: string;
  providers: ProviderId[];
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const STATUS_DOT: Record<PostStatus, string> = {
  draft: "bg-muted",
  scheduled: "bg-ink",
  publishing: "bg-warn",
  published: "bg-ok",
  partial: "bg-warn",
  failed: "bg-bad",
};

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function Calendar({ posts, basePath, canCompose }: { posts: CalendarPost[]; basePath: string; canCompose: boolean }) {
  // Dates depend on the viewer's time zone, so the grid renders after mount.
  const [today, setToday] = useState<Date | null>(null);
  const [offset, setOffset] = useState(0);
  useEffect(() => setToday(new Date()), []);

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarPost[]>();
    for (const post of posts) {
      const key = dayKey(new Date(post.scheduledAt));
      map.set(key, [...(map.get(key) ?? []), post]);
    }
    for (const list of map.values()) list.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    return map;
  }, [posts]);

  if (!today) {
    return <div className="card h-[32rem] animate-pulse" aria-busy="true" aria-label="Loading calendar" />;
  }

  const month = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  const leading = (month.getDay() + 6) % 7; // Monday first
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cellCount = Math.ceil((leading + daysInMonth) / 7) * 7;
  const cells = Array.from({ length: cellCount }, (_, index) => new Date(month.getFullYear(), month.getMonth(), index - leading + 1));
  const todayKey = dayKey(today);
  const agenda = cells
    .filter((date) => date.getMonth() === month.getMonth())
    .map((date) => ({ date, items: byDay.get(dayKey(date)) ?? [] }))
    .filter((entry) => entry.items.length > 0);
  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

  return (
    <section aria-label="Publishing calendar">
      <div className="mb-3 flex items-center gap-2">
        <h1 className="mr-auto text-2xl">
          {new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(month)}
        </h1>
        <button type="button" className="btn btn-sm" onClick={() => setOffset((value) => value - 1)} aria-label="Previous month">
          ←
        </button>
        <button type="button" className="btn btn-sm" onClick={() => setOffset(0)} disabled={offset === 0}>
          Today
        </button>
        <button type="button" className="btn btn-sm" onClick={() => setOffset((value) => value + 1)} aria-label="Next month">
          →
        </button>
      </div>

      <div className="card hidden overflow-hidden md:block">
        <div className="grid grid-cols-7 border-b border-line bg-wash/60">
          {WEEKDAYS.map((day) => (
            <div key={day} className="eyebrow px-2 py-1.5">
              {day}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {cells.map((date) => {
            const key = dayKey(date);
            const inMonth = date.getMonth() === month.getMonth();
            const items = byDay.get(key) ?? [];
            const isPast = key < todayKey;
            return (
              <div
                key={key}
                className={`group min-h-28 min-w-0 border-r border-b border-line p-1.5 [&:nth-child(7n)]:border-r-0 ${inMonth ? "" : "bg-wash/40 text-muted"}`}
              >
                <div className="mb-1 flex items-center justify-between">
                  <span
                    className={`font-mono text-xs ${key === todayKey ? "rounded bg-accent px-1.5 py-0.5 font-semibold text-white" : ""}`}
                  >
                    {date.getDate()}
                  </span>
                  {canCompose && !isPast ? (
                    <Link
                      href={`${basePath}/compose?date=${key}`}
                      className="rounded px-1 text-sm text-muted opacity-0 group-hover:opacity-100 hover:bg-wash focus:opacity-100"
                      aria-label={`New post on ${key}`}
                    >
                      +
                    </Link>
                  ) : null}
                </div>
                <ul className="space-y-1">
                  {items.map((post) => (
                    <li key={post.id}>
                      <PostChip post={post} basePath={basePath} time={timeFormat.format(new Date(post.scheduledAt))} />
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>

      {/* Small screens get an agenda for the month instead of a seven-column grid. */}
      <div className="md:hidden">
        {agenda.length === 0 ? (
          <p className="card px-4 py-6 text-sm text-muted">Nothing on the calendar this month.</p>
        ) : (
          <ul className="space-y-4">
            {agenda.map(({ date, items }) => (
              <li key={dayKey(date)}>
                <p className={`eyebrow mb-1.5 ${dayKey(date) === todayKey ? "text-accent" : ""}`}>
                  {new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(date)}
                </p>
                <ul className="space-y-1.5">
                  {items.map((post) => (
                    <li key={post.id}>
                      <PostChip post={post} basePath={basePath} time={timeFormat.format(new Date(post.scheduledAt))} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function PostChip({ post, basePath, time }: { post: CalendarPost; basePath: string; time: string }) {
  return (
    <Link
      href={`${basePath}/posts/${post.id}`}
      className="block overflow-hidden rounded border border-line bg-paper px-1.5 py-1 text-xs hover:border-ink/40"
    >
      <span className="flex items-center gap-1 whitespace-nowrap">
        <span className={`inline-block size-1.5 shrink-0 rounded-full ${STATUS_DOT[post.status]}`} />
        <span className="font-mono text-[10px] text-muted">{time}</span>
        <span className="sr-only">{post.status}</span>
      </span>
      <span className="mt-0.5 line-clamp-2 block break-words text-ink">{post.text || "(no text)"}</span>
      {post.providers.length > 0 ? (
        <span className="mt-1 flex flex-wrap gap-0.5">
          {post.providers.map((provider) => (
            <ProviderTag key={provider} provider={provider} />
          ))}
        </span>
      ) : null}
    </Link>
  );
}
