// In-memory live event hub behind the SSE stream. Each channel keeps its last 500 events so a
// phone that drops off can resume from Last-Event-ID. After a restart (unknown boot id) or when
// the gap fell out of the buffer, the subscriber is told to fetch a snapshot instead (eng review R7).
import { randomUUID } from "node:crypto";

export type StreamType = "message" | "market" | "bet" | "odds" | "resolved" | "result" | "paid" | "fx" | "snapshot" | "left";
export type StreamEvent = { id: string; channel: string; type: StreamType; data: unknown };
type Stored = StreamEvent & { seq: number; to?: string };

type Listener = { channels: Set<string>; send: (e: StreamEvent) => void; userId?: string; end?: () => void };

export class Hub {
  private seq = 0;
  private buffers = new Map<string, Stored[]>();
  /** Highest sequence number evicted from each channel's buffer. */
  private evicted = new Map<string, number>();
  private listeners = new Set<Listener>();

  constructor(
    readonly bootId: string = randomUUID().slice(0, 8),
    private perChannel = 500,
  ) {}

  /** The id a client resumes from: everything after it is new to that client. */
  get latestId(): string {
    return `${this.bootId}-${this.seq}`;
  }

  /** Tell everyone on a channel, or with `to`, only that user. */
  publish(channel: string, ev: { type: StreamType; data: unknown; to?: string }): StreamEvent {
    const stored: Stored = { id: `${this.bootId}-${++this.seq}`, channel, type: ev.type, data: ev.data, seq: this.seq, to: ev.to };
    const buf = this.buffers.get(channel) ?? [];
    buf.push(stored);
    if (buf.length > this.perChannel) this.evicted.set(channel, buf.shift()!.seq);
    this.buffers.set(channel, buf);
    const out = strip(stored);
    for (const l of this.listeners) if (l.channels.has(channel) && isFor(stored, l.userId)) l.send(out);
    return out;
  }

  /** This user is out of a channel: nothing more reaches them there, and their app is told. */
  drop(userId: string, channel: string) {
    for (const l of this.listeners) {
      if (l.userId === userId && l.channels.delete(channel)) l.send({ id: this.latestId, channel, type: "left", data: null });
    }
  }

  /** End a user's live connections, or everyone's. Apps still signed in reconnect by themselves. */
  disconnect(userId?: string) {
    for (const l of [...this.listeners]) if (userId === undefined || l.userId === userId) l.end?.();
  }

  /** How many connections are watching a channel right now (the demo friends bet only for an audience). */
  watchers(channel: string): number {
    let n = 0;
    for (const l of this.listeners) if (l.channels.has(channel)) n++;
    return n;
  }

  /**
   * Start delivering live events on `channels`. Returns the events missed since `lastEventId`
   * (in publish order) and the channels that need a snapshot because the gap cannot be replayed.
   */
  subscribe(channels: string[], lastEventId: string | undefined, send: (e: StreamEvent) => void, who: { userId?: string; end?: () => void } = {}) {
    const listener: Listener = { channels: new Set(channels), send, ...who };
    const since = parseId(lastEventId, this.bootId);
    const needsSnapshot: string[] = [];
    const replay: Stored[] = [];
    for (const ch of channels) {
      if (since === undefined || since > this.seq || (this.evicted.get(ch) ?? 0) > since) {
        needsSnapshot.push(ch);
        continue;
      }
      for (const e of this.buffers.get(ch) ?? []) if (e.seq > since && isFor(e, who.userId)) replay.push(e);
    }
    replay.sort((a, b) => a.seq - b.seq);
    this.listeners.add(listener);
    return { replay: replay.map(strip), needsSnapshot, unsubscribe: () => this.listeners.delete(listener) };
  }
}

const isFor = (e: Stored, userId?: string) => e.to === undefined || e.to === userId;

function strip({ seq: _seq, to: _to, ...e }: Stored): StreamEvent {
  return e;
}

/** Sequence number from "<boot>-<n>" if it belongs to this boot, else undefined. */
function parseId(id: string | undefined, bootId: string): number | undefined {
  if (!id) return undefined;
  const i = id.lastIndexOf("-");
  if (i < 0 || id.slice(0, i) !== bootId) return undefined;
  const n = Number(id.slice(i + 1));
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}
