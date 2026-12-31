import assert from "node:assert/strict";
import { test } from "node:test";
import { BUDGET, KEEP, Rooms, type RoomsDeps, type Send, parseState } from "../server/rooms.ts";

const agents = ["Ada", "Bob", "Cai", "Dan"].map((title) => ({ title, id: title.toLowerCase() }));
async function setup(deps: Partial<RoomsDeps> = {}) {
  const rooms = new Rooms([], { changed() {}, notify() {}, ...deps });
  const { id } = await rooms.create("example", agents);
  const sent: string[] = [];
  const send: Send = async (to) => {
    sent.push(to);
  };
  const current = () => rooms.byId(id);
  return { rooms, id, send, sent, current };
}

test("direct, nested, self, human, all and departed-author replies use the immediate author's ID", async () => {
  const { rooms, id, send, sent } = await setup();
  const reply = async (author: string | null, replyTo: number, text = "OK") => {
    sent.length = 0;
    return (await rooms.post(send, id, author, text, { replyTo })).receipt;
  };
  await rooms.post(send, id, "ada", "start");
  await reply("bob", 1);
  assert.deepEqual(sent, ["ada"]);
  await reply("cai", 2, "@ada @bob @cai @ada");
  assert.deepEqual(sent, ["ada", "bob"]);
  await reply(null, 3);
  assert.deepEqual(sent, ["cai"]);
  await reply("dan", 4);
  assert.equal(sent.length, 0);
  await reply("dan", 5);
  assert.equal(sent.length, 0);
  await reply("dan", 1, "@all @ada @bob");
  assert.deepEqual(sent, ["ada", "bob", "cai"]);
  await rooms.removeMember(id, "ada");
  await rooms.addMember(send, id, { id: "replacement", title: "Ada" });
  const result = await reply(null, 1);
  assert.deepEqual(result.warnings, ["author_left"]);
  assert.equal(sent.length, 0);
  await reply("dan", 1, "@bob answer as well");
  assert.deepEqual(sent, ["bob"]);
  await reply(null, 1, "@ada new assignee");
  assert.deepEqual(sent, ["replacement"], "an explicit mention can still address the new member");
});

test("unknown, incomplete, literal and stale addresses never fall back to all members", async () => {
  const { rooms, id, send, sent, current } = await setup();
  for (const text of ["@", "@Bo", "@missing help", "@ada @missing", "@all @missing"]) {
    await assert.rejects(rooms.post(send, id, null, text), /mention/);
  }
  await assert.rejects(rooms.post(send, id, null, "@bob", { recipients: ["someone-else"] }), /成员/);
  assert.equal(current().messages.length, 0);
  for (const text of ["`@all`", "test@bob.example", "https://example.test/@all", "\\@bob", "[@ada](url)"]) {
    await rooms.post(send, id, null, text);
  }
  await rooms.post(send, id, null, "@nonexistent @all", { quiet: true });
  await rooms.post(send, id, null, "quiet reply @bob", { quiet: true, replyTo: 1 });
  assert.equal(sent.length, 0);
  await rooms.post(send, id, null, "normal top-level post");
  assert.deepEqual(sent, ["ada", "bob", "cai", "dan"]);
});

test("paused replies resume only for their audience, preserving the source agent", async () => {
  const { rooms, id, send, sent } = await setup();
  await rooms.post(send, id, "ada", "one");
  await rooms.setPaused(send, id, true);
  const paused = await rooms.post(send, id, "bob", "answer @dan", { replyTo: 1 });
  assert.deepEqual(
    paused.receipt.delivery.map((d) => [d.handle, d.status, d.reason]),
    [
      ["ada", "skipped", "manual"],
      ["dan", "skipped", "manual"],
    ],
  );
  await rooms.post(send, id, null, "@all", { quiet: true });
  assert.equal(sent.length, 0);
  await rooms.setPaused(
    async (to, text, from) => {
      assert.equal(from, "bob");
      assert.match(text, /answer @dan/);
      sent.push(to);
    },
    id,
    false,
  );
  assert.deepEqual(sent, ["ada", "dan"]);
  await rooms.setPaused(send, id, true);
  await rooms.setPaused(send, id, false);
  assert.equal(sent.length, 2);
});

test("a reply counts distinct agents once and refuses an entire over-budget batch", async () => {
  const { rooms, id, send, sent, current } = await setup();
  await rooms.post(send, id, "ada", "one");
  for (let i = 0; i < BUDGET - 1; i++) await rooms.post(send, id, "bob", "@ada @ada", { replyTo: 1 });
  const { receipt } = await rooms.post(send, id, "bob", "@dan", { replyTo: 1 });
  assert.deepEqual(
    receipt.delivery.map((d) => d.reason),
    ["budget", "budget"],
  );
  assert.equal(sent.length, BUDGET - 1);
  assert.equal(current().deliveries, BUDGET - 1);
  assert.equal(current().paused, "budget");
  assert.match(current().messages.at(-1)!.text, /2 agent deliveries requested with 1 of/);
});

test("a failed message survives a short read, a reload and more than one envelope of context", async () => {
  const { rooms, id, send, current } = await setup();
  const result = await rooms.post(
    async () => {
      throw Error("offline");
    },
    id,
    "ada",
    "@bob original",
  );
  assert.equal(result.receipt.delivery[0].status, "failed");
  for (let i = 0; i < 35; i++) await rooms.post(send, id, "ada", "background " + i);
  assert.match(rooms.read(current(), current().members[1], 1), /background 34/);
  assert.equal(current().members[1].cursor, 0);
  const next = new Rooms(parseState(JSON.stringify({ rooms: rooms.rooms })), { changed() {}, notify() {} });
  const payloads: string[] = [];
  await next.post(
    async (_id, text) => {
      payloads.push(text);
    },
    id,
    "ada",
    "@bob new",
  );
  assert.equal(payloads.length, 1);
  assert.match(payloads[0], /\[#1\].*original/);
  assert.match(payloads[0], /@bob new/);
  assert.equal(next.byId(id).messages[0].delivery![0].status, "accepted");
  assert.equal(next.byId(id).members[1].cursor, next.byId(id).messages.length);
  await assert.rejects(next.retry(send, id, 1));
});

test("a slow delivery serializes only its recipient and never advances past its own trigger", async () => {
  const { rooms, id, current } = await setup();
  let ready!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  const send: Send = async (to, text) => {
    order.push(to);
    if (order.length === 1) {
      ready();
      await gate;
    } else if (to === "bob") {
      assert.equal(current().members[1].cursor, 1);
      assert.doesNotMatch(text, /first message/);
      assert.match(text, /second message/);
    }
  };
  const first = rooms.post(send, id, "ada", "@bob first message");
  await entered;
  assert.equal(current().members[1].cursor, 0);
  const second = rooms.post(send, id, "ada", "@bob second message");
  await rooms.post(send, id, "ada", "@cai third message");
  assert.deepEqual(order, ["bob", "cai"]);
  release();
  const results = await Promise.all([first, second]);
  assert.deepEqual(
    results.map((r) => r.receipt.delivery[0].status),
    ["accepted", "accepted"],
  );
  assert.deepEqual(order, ["bob", "cai", "bob"]);
  assert.equal(current().members[1].cursor, 2);
});

test("an accepted wake with a failed acknowledgement write returns a warning and a retry cannot duplicate it", async (t) => {
  t.mock.method(console, "error", () => {});
  let fail = false;
  let disk = "";
  const { rooms, id, sent, current } = await setup({
    async save(state) {
      if (fail) throw Error("disk");
      disk = JSON.stringify(state);
    },
  });
  const send: Send = async (to) => {
    sent.push(to);
    assert.equal(parseState(disk)[0].messages.length, 1);
    fail = true;
  };
  const post = () => rooms.post(send, id, null, "@bob question", { requestId: "one" });
  const { receipt } = await post();
  assert.equal(receipt.delivery[0].status, "accepted");
  assert.deepEqual(receipt.warnings, ["unconfirmed"]);
  assert.equal(current().members[1].cursor, 0);
  assert.deepEqual(current(), parseState(disk)[0]);
  fail = false;
  const replay = await post();
  assert.equal(replay.receipt.delivery[0].status, "pending");
  assert.deepEqual(sent, ["bob"]);
  assert.equal(current().messages.length, 1);
});

test("trimming while a send is in flight cannot advance the cursor to later posts", async () => {
  const { rooms, id, send, current } = await setup();
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const first = rooms.post(async () => gate, id, "ada", "@bob old");
  for (let i = 0; i < KEEP; i++) await rooms.post(send, id, "cai", "later");
  resume();
  await first;
  assert.equal(current().messages[0].seq, 2);
  assert.equal(current().members[1].cursor, 0);
});

test("a synchronous broadcast coalesces receipts without republishing private confirmations", async () => {
  let writes = 0;
  let snapshots = 0;
  const { rooms, id, send, sent } = await setup({
    async save() {
      writes++;
    },
    changed() {
      snapshots++;
    },
  });
  writes = 0;
  snapshots = 0;
  await rooms.post(send, id, null, "everyone");
  assert.equal(sent.length, 4);
  assert.equal(writes, 2);
  assert.equal(snapshots, 1);
  await rooms.markSeen(id, []);
  assert.equal(writes, 2);
});

test("an active legacy transcript and a budget notice cannot turn a targeted resume into a broadcast", async () => {
  const { rooms, id, send, sent, current } = await setup();
  current().messages.push({ seq: 1, agentId: "ada", text: "legacy", from: "ada", at: new Date().toISOString() });
  await rooms.setPaused(send, id, true);
  await rooms.post(send, id, "bob", "answer", { replyTo: 1 });
  await rooms.setPaused(send, id, false);
  assert.deepEqual(sent, ["ada"]);
  current().deliveries = BUDGET;
  await rooms.post(send, id, "bob", "again", { replyTo: 1 });
  await rooms.setPaused(send, id, false);
  assert.deepEqual(sent, ["ada", "ada"]);
});

test("retrying one failed target while another send is running does not enqueue it twice", async () => {
  const { rooms, id } = await setup();
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let failed!: () => void;
  const ready = new Promise<void>((r) => {
    failed = r;
  });
  const calls: string[] = [];
  const send: Send = async (to) => {
    calls.push(to);
    if (to === "bob" && calls.filter((id) => id === "bob").length === 1) {
      failed();
      throw Error("offline");
    }
    if (to === "cai") {
      await gate;
      throw Error("still offline");
    }
  };
  const original = rooms.post(send, id, null, "@bob @cai hello");
  await ready;
  await new Promise<void>((r) => setImmediate(r));
  const retried = rooms.retry(send, id, 1);
  await new Promise<void>((r) => setImmediate(r));
  release();
  await Promise.all([retried, original]);
  assert.deepEqual(calls, ["bob", "cai", "bob"]);
});
