import { openAsBlob } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { DateTime } from "luxon";
import type { TelegramTopicStore } from "./telegram-topics.js";

const TELEGRAM_TIMEZONE = "Asia/Ho_Chi_Minh";

type TelegramResponse = {
  ok: boolean;
  description?: string;
  parameters?: { retry_after?: number };
  result?: { message_thread_id?: number };
};

export type TelegramTopicsOptions = {
  store: TelegramTopicStore;
  retentionMonths: number;
};

export type TelegramClientOptions = {
  topics?: TelegramTopicsOptions;
  now?: () => DateTime;
};

class TelegramHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

function isRetryable(error: unknown): boolean {
  if (error instanceof TelegramHttpError) {
    return error.status === 429 || error.status >= 500;
  }
  return true;
}

export class TelegramClient {
  private chain: Promise<void> = Promise.resolve();
  private topicLoad: Promise<void> | null = null;
  private topicUnavailable = false;

  constructor(
    private readonly token: string,
    private readonly chatId: string,
    private readonly uploadTimeoutSeconds: number,
    private readonly options: TelegramClientOptions = {},
  ) {}

  sendPhoto(image: Buffer, caption: string): Promise<void> {
    return this.enqueue(async () => {
      const threadId = await this.threadIdForToday();
      await this.callWithRetry(
        "sendPhoto",
        "photo",
        () => new Blob([new Uint8Array(image)], { type: "image/jpeg" }),
        "snapshot.jpg",
        caption,
        false,
        threadId,
      );
    });
  }

  sendVideo(filePath: string, caption: string): Promise<void> {
    return this.enqueue(async () => {
      const threadId = await this.threadIdForToday();
      await this.callWithRetry(
        "sendVideo",
        "video",
        () => openAsBlob(filePath, { type: "video/mp4" }),
        "clip.mp4",
        caption,
        true,
        threadId,
      );
    });
  }

  async sendTestMessage(text: string): Promise<void> {
    const threadId = await this.threadIdForToday();
    const payload: Record<string, unknown> = { chat_id: this.chatId, text };
    if (threadId !== null) payload.message_thread_id = threadId;
    const response = await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => null)) as TelegramResponse | null;
    if (!response.ok || !body?.ok) {
      throw new TelegramHttpError(
        `Telegram sendMessage failed (${response.status}): ${body?.description ?? response.statusText}`,
        response.status,
      );
    }
  }

  private async threadIdForToday(): Promise<number | null> {
    const topics = this.options.topics;
    if (!topics || this.topicUnavailable) return null;
    const now = (this.options.now?.() ?? DateTime.now().setZone(TELEGRAM_TIMEZONE)).setZone(TELEGRAM_TIMEZONE);
    const month = now.toFormat("yyyy-LL");
    if (!this.topicLoad) {
      this.topicLoad = topics.store.load().then(() => undefined);
    }
    await this.topicLoad;
    const existing = topics.store.get(month);
    if (existing !== null) return existing;
    const created = await this.createTopic(topics, month);
    if (created === null) return null;
    await topics.store.set(month, created);
    await this.pruneTopics(topics, now);
    return created;
  }

  private async createTopic(topics: TelegramTopicsOptions, name: string): Promise<number | null> {
    try {
      const response = await fetch(`https://api.telegram.org/bot${this.token}/createForumTopic`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: this.chatId, name }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await response.json().catch(() => null)) as TelegramResponse | null;
      const threadId = body?.result?.message_thread_id;
      if (!response.ok || !body?.ok || typeof threadId !== "number") {
        this.topicUnavailable = true;
        return null;
      }
      return threadId;
    } catch {
      // Transient network error: skip the topic for this message and retry next time.
      return null;
    }
  }

  private async pruneTopics(topics: TelegramTopicsOptions, now: DateTime): Promise<void> {
    if (topics.retentionMonths <= 0) return;
    const current = now.toFormat("yyyy-LL");
    const cutoff = now.startOf("month").minus({ months: topics.retentionMonths }).toFormat("yyyy-LL");
    const expired = Object.keys(await topics.store.load()).filter(
      (month) => /^\d{4}-\d{2}$/.test(month) && month < cutoff && month !== current,
    );
    if (expired.length === 0) return;
    const removed: string[] = [];
    for (const month of expired) {
      const threadId = topics.store.get(month);
      if (threadId === null) continue;
      try {
        const response = await fetch(`https://api.telegram.org/bot${this.token}/deleteForumTopic`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: this.chatId, message_thread_id: threadId }),
          signal: AbortSignal.timeout(15_000),
        });
        if (response.ok) removed.push(month);
      } catch {
        // Keep the entry so pruning retries later.
      }
    }
    if (removed.length > 0) await topics.store.remove(removed);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async callWithRetry(
    method: string,
    field: string,
    makeBlob: () => Blob | Promise<Blob>,
    filename: string,
    caption: string,
    supportsStreaming: boolean,
    messageThreadId: number | null,
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const blob = await makeBlob();
        await this.call(method, field, blob, filename, caption, supportsStreaming, messageThreadId);
        return;
      } catch (error) {
        lastError = error;
        if (!isRetryable(error) || attempt === 3) break;
        const retryAfter = error instanceof TelegramHttpError ? error.retryAfterMs : undefined;
        await delay(retryAfter ?? attempt * 2000);
      }
    }
    throw lastError;
  }

  private async call(
    method: string,
    field: string,
    blob: Blob,
    filename: string,
    caption: string,
    supportsStreaming: boolean,
    messageThreadId: number | null,
  ): Promise<void> {
    const form = new FormData();
    form.set("chat_id", this.chatId);
    form.set("caption", caption);
    if (messageThreadId !== null) form.set("message_thread_id", String(messageThreadId));
    if (supportsStreaming) form.set("supports_streaming", "true");
    form.set(field, blob, filename);

    const response = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(this.uploadTimeoutSeconds * 1000),
    });
    const body = (await response.json().catch(() => null)) as TelegramResponse | null;
    if (!response.ok || !body?.ok) {
      const retryAfterSeconds = body?.parameters?.retry_after;
      const retryAfterMs =
        typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
          ? retryAfterSeconds * 1000
          : undefined;
      throw new TelegramHttpError(
        `Telegram ${method} failed (${response.status}): ${body?.description ?? response.statusText}`,
        response.status,
        retryAfterMs,
      );
    }
  }
}
