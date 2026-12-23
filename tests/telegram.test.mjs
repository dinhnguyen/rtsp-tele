import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DateTime } from "luxon";
import { TelegramClient } from "../dist/telegram.js";
import { TelegramTopicStore } from "../dist/telegram-topics.js";

function jsonResponse(body) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function installFetch() {
  const calls = [];
  let responder = null;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = String(url).split("/").pop();
    let payload = init.body;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {}
    }
    calls.push({ method, payload });
    if (responder) return responder(method, payload);
    if (method === "createForumTopic") return jsonResponse({ ok: true, result: { message_thread_id: 42 } });
    return jsonResponse({ ok: true, result: true });
  };
  return {
    calls,
    setResponder: (fn) => {
      responder = fn;
    },
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test("TelegramClient monthly topics creates one topic per month and reuses it for photo and video", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rtsp-tg-"));
  const file = path.join(dir, "topics.json");
  const clip = path.join(dir, "clip.mp4");
  await writeFile(clip, "video");
  const fetchMock = installFetch();
  try {
    let day = DateTime.fromISO("2026-12-23T10:00:00", { zone: "Asia/Ho_Chi_Minh" });
    const store = new TelegramTopicStore(file, "-100123");
    const client = new TelegramClient("tok", "-100123", 5, {
      topics: { store, retentionMonths: 1 },
      now: () => day,
    });

    await client.sendPhoto(Buffer.from("jpg"), "photo 1");
    await client.sendVideo(clip, "video 1");
    await client.sendPhoto(Buffer.from("jpg"), "photo 2");

    const creates = fetchMock.calls.filter((call) => call.method === "createForumTopic");
    assert.equal(creates.length, 1);
    assert.equal(creates[0].payload.chat_id, "-100123");
    assert.equal(creates[0].payload.name, "2026-12");

    const sends = fetchMock.calls.filter((call) => call.method !== "createForumTopic");
    assert.equal(sends.length, 3);
    for (const call of sends) {
      assert.equal(call.payload.get("chat_id"), "-100123");
      assert.equal(call.payload.get("message_thread_id"), "42");
    }

    await client.sendPhoto(Buffer.from("jpg"), "photo 3");
    const createsSameMonth = fetchMock.calls.filter((call) => call.method === "createForumTopic");
    assert.equal(createsSameMonth.length, 1);

    day = DateTime.fromISO("2027-01-02T00:05:00", { zone: "Asia/Ho_Chi_Minh" });
    fetchMock.setResponder((method) =>
      method === "createForumTopic"
        ? jsonResponse({ ok: true, result: { message_thread_id: 77 } })
        : jsonResponse({ ok: true, result: true }),
    );
    await client.sendPhoto(Buffer.from("jpg"), "photo 4");
    const createsAfter = fetchMock.calls.filter((call) => call.method === "createForumTopic");
    assert.equal(createsAfter.length, 2);
    assert.equal(createsAfter[1].payload.name, "2027-01");
    const lastSend = fetchMock.calls.at(-1);
    assert.equal(lastSend.payload.get("message_thread_id"), "77");

    const reloaded = new TelegramTopicStore(file, "-100123");
    const topics = await reloaded.load();
    assert.deepEqual(topics, { "2026-12": 42, "2027-01": 77 });
  } finally {
    fetchMock.restore();
  }
});

test("TelegramClient falls back to the main chat when creating a topic fails", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rtsp-tg-"));
  const store = new TelegramTopicStore(path.join(dir, "topics.json"), "-100123");
  const fetchMock = installFetch();
  try {
    fetchMock.setResponder((method) => {
      if (method === "createForumTopic") {
        return new Response(JSON.stringify({ ok: false, description: "Bad Request: chat is not a forum" }), { status: 400 });
      }
      return jsonResponse({ ok: true, result: true });
    });
    const client = new TelegramClient("tok", "-100123", 5, {
      topics: { store, retentionMonths: 1 },
      now: () => DateTime.fromISO("2026-12-23T10:00:00", { zone: "Asia/Ho_Chi_Minh" }),
    });

    await client.sendPhoto(Buffer.from("jpg"), "photo 1");
    await client.sendPhoto(Buffer.from("jpg"), "photo 2");

    assert.equal(fetchMock.calls.filter((call) => call.method === "createForumTopic").length, 1);
    const sends = fetchMock.calls.filter((call) => call.method === "sendPhoto");
    assert.equal(sends.length, 2);
    for (const call of sends) {
      assert.equal(call.payload.get("message_thread_id"), null);
    }
  } finally {
    fetchMock.restore();
  }
});

test("TelegramClient prunes topics older than retentionMonths when creating a new month topic", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rtsp-tg-"));
  const file = path.join(dir, "topics.json");
  await writeFile(file, JSON.stringify({ chatId: "-100123", topics: { "2026-10": 7, "2026-11": 9 } }));
  const store = new TelegramTopicStore(file, "-100123");
  await store.load();
  const fetchMock = installFetch();
  try {
    const client = new TelegramClient("tok", "-100123", 5, {
      topics: { store, retentionMonths: 1 },
      now: () => DateTime.fromISO("2026-12-23T10:00:00", { zone: "Asia/Ho_Chi_Minh" }),
    });

    await client.sendPhoto(Buffer.from("jpg"), "photo");

    const deletes = fetchMock.calls.filter((call) => call.method === "deleteForumTopic");
    assert.equal(deletes.length, 1);
    assert.equal(deletes[0].payload.message_thread_id, 7);
    const topics = await store.load();
    assert.equal(topics["2026-10"], undefined);
    assert.equal(topics["2026-11"], 9);
    assert.equal(topics["2026-12"], 42);
  } finally {
    fetchMock.restore();
  }
});
