// The live stream (server-sent events). One connection for the channels on screen; switching
// circles or reconnecting after a drop resumes right after the last event seen, so nothing is
// missed or shown twice.

export type LiveEvent = { id: string; channel: string; type: string; data: unknown };

type SourceLike = {
  addEventListener(type: string, fn: (e: MessageEvent) => void): void;
  close(): void;
  onerror: (() => void) | null;
};

const TYPES = ["message", "market", "bet", "odds", "resolved", "result", "paid", "fx", "snapshot", "left"];
const RETRY_MS = 2000;

export class LiveStream {
  private src?: SourceLike;
  private channels: string[] = [];
  private lastId?: string;

  constructor(
    private o: {
      onEvent: (e: LiveEvent) => void;
      Source?: new (url: string) => SourceLike;
      schedule?: (fn: () => void, ms: number) => void;
    },
  ) {}

  setChannels(channels: string[]) {
    const next = [...new Set(channels)];
    const same = (a: string[], b: string[]) => [...a].sort().join(",") === [...b].sort().join(",");
    if (this.src && same(next, this.channels)) return;
    this.channels = next;
    this.open();
  }

  close() {
    this.src?.close();
    this.src = undefined;
  }

  private open() {
    this.close();
    if (!this.channels.length) return;
    const q = new URLSearchParams({ channels: this.channels.join(",") });
    if (this.lastId) q.set("lastEventId", this.lastId);
    const Source = this.o.Source ?? (EventSource as unknown as new (url: string) => SourceLike);
    const src = new Source(`/api/stream?${q}`);
    this.src = src;
    for (const t of TYPES) {
      src.addEventListener(t, (e) => {
        const ev = JSON.parse(e.data) as LiveEvent;
        this.lastId = ev.id;
        if (ev.type === "left") this.channels = this.channels.filter((c) => c !== ev.channel); // asking for it again would be refused
        this.o.onEvent(ev);
      });
    }
    src.onerror = () => {
      if (this.src !== src) return;
      // Close and reopen ourselves, so the resume point is the last event we actually handled.
      src.close();
      this.src = undefined;
      (this.o.schedule ?? setTimeout)(() => {
        if (!this.src) this.open();
      }, RETRY_MS);
    };
  }
}
