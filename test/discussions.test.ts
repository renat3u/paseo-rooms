import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arrange,
  assignBadges,
  author,
  badgeKey,
  dayKey,
  excerpt,
  mentionOptions,
  mentionsMe,
} from "../client/discussions.ts";
import { parseState, Rooms } from "../server/rooms.ts";
import { roomsAct, roomsWatch, type RoomMessage } from "../shared/rooms.ts";

async function setup() {
  const rooms = new Rooms([], { changed() {}, notify() {} });
  const room = await rooms.create("design", [
    { id: "a", title: "Reviewer" },
    { id: "b", title: "Reviewer" },
  ]);
  const agent = room.members[0];
  const sent: string[] = [];
  const send = async (_id: string, text: string) => {
    sent.push(text);
  };
  return { rooms, room, agent, send, sent };
}

test("explicit replies round trip through saved state, RPC, subscriptions and agent transcripts", async () => {
  const { rooms, room, agent, send, sent } = await setup();
  await rooms.post(send, room.id, agent.agentId, "What status?");
  const command = roomsAct.input.parse({ type: "post", text: "400", roomId: room.id, replyTo: 1 });
  assert.equal(command.type, "post");
  await rooms.post(send, room.id, null, command.text, { replyTo: command.replyTo });
  assert.equal(sent.length, 1, "a direct reply wakes the original agent only");
  assert.match(sent[0], /\[#2 reply to #1\] @human: 400/);
  assert.deepEqual((await rooms.post(send, room.id, agent.agentId, "fixed", { replyTo: 2 })).receipt.delivery, []);
  assert.equal(sent.length, 1, "a reply to a human does not wake unrelated agents");
  assert.match(rooms.read(rooms.byId(room.id), agent), /\[#3 reply to #2\] @reviewer: fixed/);
  const saved = parseState(JSON.stringify({ rooms: rooms.rooms }));
  assert.deepEqual(saved, rooms.rooms);
  const data = roomsWatch.event.parse({ rooms: rooms.view() });
  assert.deepEqual(
    data.rooms[0].messages.map((m) => [m.replyTo, m.agentId]),
    [
      [undefined, "a"],
      [1, null],
      [2, "a"],
    ],
  );
  assert.ok(roomsAct.input.safeParse({ type: "post", text: "legacy", roomId: room.id }).success);
  for (const bad of [0, -1, 1.5, "1"]) {
    assert.equal(roomsAct.input.safeParse({ ...command, replyTo: bad }).success, false);
  }
});

test("invalid and system targets leave state and wake-ups untouched", async () => {
  const { rooms, room, send, sent } = await setup();
  await rooms.removeMember(room.id, "b");
  const before = JSON.stringify(rooms.byId(room.id));
  await assert.rejects(rooms.post(send, room.id, null, "x", { replyTo: 1 }), /system/);
  await assert.rejects(rooms.post(send, room.id, null, "x", { replyTo: 2 }), /retained history/);
  assert.equal(JSON.stringify(rooms.byId(room.id)), before);
  assert.deepEqual(sent, []);
});

function msg(seq: number, replyTo?: number): RoomMessage {
  return {
    seq,
    replyTo,
    kind: "agent",
    from: "dev",
    text: "@someone",
    at: new Date(2026, 4, seq === 1 ? 1 : 2, 12).toISOString(),
  };
}

test("interleaved discussions flatten deep replies once, retaining direct parents", () => {
  const data = [msg(1), msg(2, 1), msg(3), msg(4, 2), msg(5, 3), msg(6, 1)];
  const view = arrange(data, "discussion");
  assert.deepEqual(
    view.rows.map((r) => r.message.seq),
    [1, 2, 4, 6, 3, 5],
  );
  assert.deepEqual(
    view.rows.map((r) => r.replies),
    [3, 0, 0, 0, 1, 0],
  );
  assert.deepEqual(
    view.rows.filter((r) => r.last).map((r) => r.message.seq),
    [6, 5],
  );
  assert.equal(view.rows[2].parent?.seq, 2);
  assert.equal(view.roots.get(4), 1);
  const timeline = arrange(data, "time");
  assert.deepEqual(
    timeline.rows.map((r) => r.message.seq),
    [1, 2, 3, 4, 5, 6],
  );
  assert.equal(timeline.rows[3].parent?.seq, 2);
  assert.equal(timeline.rows[2].parent, undefined, "mentions never imply a reply");
  const filtered = arrange(data, "discussion", dayKey(data[1].at));
  assert.deepEqual(
    filtered.rows.map((r) => r.message.seq),
    [2, 4, 3, 5, 6],
  );
  assert.equal(filtered.rows[0].parent?.seq, 1);
  assert.equal(filtered.days.length, 2);
});

test("orphan, self, forward, and system references cannot hide messages", () => {
  const data = [
    msg(2, 1),
    msg(3, 2),
    msg(4, 4),
    msg(5, 6),
    msg(6, 5),
    { ...msg(7), kind: "system" as const },
    msg(8, 7),
  ];
  const view = arrange(data, "discussion");
  assert.deepEqual(
    view.rows.map((r) => r.message.seq),
    [2, 3, 4, 5, 6, 7, 8],
  );
  assert.deepEqual([...view.roots.values()], [2, 2, 4, 5, 5, 7, 8]);
});

test("a reply quotes the first readable line without repeating rich formatting", () => {
  assert.equal(
    excerpt({ ...msg(1), text: "@human I tested `400` and **200**.\n\n| table |" }),
    "I tested 400 and 200.",
  );
  assert.equal(excerpt({ ...msg(1), text: "@human" }), "@human");
});

test("identity and authorship survive duplicate titles, removal and handle reuse", async () => {
  const { rooms, room, agent, send } = await setup();
  await rooms.post(send, room.id, agent.agentId, "@human check");
  const old = rooms.view()[0];
  const original = old.messages[0];
  assert.equal(author(old, original), "Reviewer · @reviewer");
  assert.equal(mentionsMe(original), true);
  assert.equal(mentionsMe({ ...original, text: "@human-helper" }), false);
  assert.equal(mentionOptions(old, "reviewer").at(-1)?.handle, "reviewer");
  assert.equal(mentionOptions(old, "").at(-1)?.handle, "all");
  const key = badgeKey(old.members[1].agentId);
  await rooms.removeMember(room.id, "a");
  await rooms.addMember(send, room.id, { id: "c", title: "Reviewer" });
  const current = rooms.view()[0];
  assert.equal(current.members[1].handle, "reviewer");
  assert.equal(author(current, original), "@reviewer");
  assert.equal(badgeKey(current.members[0].agentId), key);
});

test("a full room has distinct badges, including members with colliding ID hashes", async () => {
  const { rooms, room } = await setup();
  const ids: string[] = [];
  for (let n = 0; ids.length < 30 && n < 100000; n++) {
    if (badgeKey(String(n)) === 7) ids.push(String(n));
  }
  assert.equal(ids.length, 30);
  room.members = ids.map((agentId) => ({ agentId, handle: agentId, title: agentId, cursor: 0 }));
  const before = assignBadges(rooms.view());
  assert.equal(new Set(before.values()).size, 30);
  room.members.shift();
  room.members.reverse();
  const after = assignBadges(rooms.view(), before);
  for (const { agentId } of room.members) assert.equal(after.get(agentId), before.get(agentId));
});
