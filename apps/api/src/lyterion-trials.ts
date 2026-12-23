export interface TrialStatus {
  status: string;
  songId?: string;
}

const TIMEOUT_MS = 45_000;

/** Lyterion's songs on trial: files in a folder of their own that it can take back. An older Lyterion answers 404 and nothing is fetched. */
export class LyterionTrials {
  constructor(
    private readonly lyterion: { url: string; token: string },
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async post<T>(path: string, body: unknown): Promise<{ status: number; body: T | null }> {
    const response = await this.fetcher(`${this.lyterion.url}/api/rpc/api-reference/player/${path}`, {
      method: "POST",
      headers: { "x-lyterion-token": this.lyterion.token, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => null);
    if (!response) return { status: 0, body: null };
    return { status: response.status, body: response.ok ? ((await response.json().catch(() => null)) as T | null) : null };
  }

  /** `refused` when it can't make sense of the song; null when it is busy or away and worth asking again. */
  async add(input: string): Promise<{ recordingId: string } | "refused" | null> {
    const { status, body } = await this.post<{ recordingId?: unknown }>("trial", { input });
    if (status === 400) return "refused";
    return typeof body?.recordingId === "string" ? { recordingId: body.recordingId } : null;
  }

  async status(recordingId: string): Promise<TrialStatus | null> {
    const { body } = await this.post<TrialStatus>("wishlist/status", { recordingId });
    return typeof body?.status === "string" ? body : null;
  }

  async keep(recordingId: string): Promise<boolean> {
    return (await this.post<{ kept?: boolean }>("trial/keep", { recordingId })).body?.kept === true;
  }

  /** `checked` is whose likes were read. Lyterion refuses, and answers who is missing, when someone else used Navidrome since the song came. */
  async remove(recordingId: string, checked: string[], since: number): Promise<{ asked: boolean; unchecked: string[] }> {
    const { body } = await this.post<{ asked?: boolean; unchecked?: string[] }>("trial/remove", { recordingId, checked, since });
    return { asked: body?.asked === true, unchecked: body?.unchecked ?? [] };
  }
}
