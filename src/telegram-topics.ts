import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

type TopicsFile = {
  chatId: string;
  topics: Record<string, number>;
};

export class TelegramTopicStore {
  private data: TopicsFile;

  constructor(
    private readonly filePath: string,
    private readonly chatId: string,
  ) {
    this.data = { chatId, topics: {} };
  }

  async load(): Promise<Record<string, number>> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as Partial<TopicsFile>;
      if (parsed && typeof parsed === "object" && parsed.chatId === this.chatId && parsed.topics) {
        this.data = { chatId: this.chatId, topics: { ...parsed.topics } };
      } else {
        this.data = { chatId: this.chatId, topics: {} };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.data = { chatId: this.chatId, topics: {} };
      }
    }
    return { ...this.data.topics };
  }

  get(day: string): number | null {
    return this.data.topics[day] ?? null;
  }

  async set(day: string, threadId: number): Promise<void> {
    this.data.topics[day] = threadId;
    await this.save();
  }

  async remove(days: string[]): Promise<void> {
    for (const day of days) delete this.data.topics[day];
    await this.save();
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
  }
}
