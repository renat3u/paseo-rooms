import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionsMe } from "../client/discussions.ts";
import { visibleMentions, type Position } from "../client/visibility.ts";
import { Rooms, parseState } from "../server/rooms.ts";
import { completion, mentions, scanMentions } from "../shared/mentions.ts";
import { type RoomMessage, roomsAct, roomsWatch } from "../shared/rooms.ts";

function mention(seq: number): RoomMessage {
  return {
    seq,
    agentId: "a",
    kind: "agent",
    from: "alice",
    text: "@human",
    at: "2026-01-01",
    unreadMention: true,
  };
}

test("routing, notification, counting and styling ignore literal mentions", async () => {
  const notes: string[] = [];
  const rooms = new Rooms([], {
    changed() {},
    notify(_room, title) {
      notes.push(title);
    },
  });
  const { id } = await rooms.create("demo", [
    { id: "a", title: "Alice" },
    { id: "b", title: "Bob" },
  ]);
  const sent: string[] = [];
  const send = async (to: string) => {
    sent.push(to);
  };
  for (const text of [
    "`@all @human`",
    "``some ` @bob @human``",
    "```sh\n@all\n@human\n```",
    "~~~txt\n@human @all\n~~~",
    "```\n@bob @human",
    "me@bob me@human.test",
    "https://site.test/@all?q=@bob#@human",
    "www.test.example/@human",
    "<https://test/?q=@human>",
    "[@human](https://example.test/@all)",
    "![see @all](pic 'by @human')",
    "[@human][ref]",
    "mailto:me@bob",
    "\\@bob \\@human",
    "@all_other /@human @human.io @@bob",
    "`@human",
    "```js\nconsole.log('@bob')\n```",
  ]) {
    assert.deepEqual([...mentions(text)], [], text);
    assert.equal(mentionsMe({ ...mention(1), text }), false, text);
    assert.equal(completion(text), undefined, text);
    await rooms.post(send, id, "a", text);
  }
  assert.equal(sent.length, 0);
  assert.equal(notes.length, 0);
  assert.equal(rooms.view()[0].mentions, 0);
  assert.deepEqual([...mentions("```js\nconst fence = '```';\n@all @human\n```\n@bob")], ["bob"]);
  assert.deepEqual([...mentions("````\n```\n@all\n````\n@bob")], ["bob"]);
  const mixed = "示例 `@all`，请 @Bob、@human 核对。**@BOB**";
  assert.deepEqual(
    scanMentions(mixed).map((m) => mixed.slice(m.start, m.end)),
    ["@Bob", "@human", "@BOB"],
  );
  await rooms.post(send, id, "a", mixed);
  assert.deepEqual(sent, ["b"]);
  assert.equal(notes.length, 1);
  assert.equal(rooms.view()[0].mentions, 1);
  assert.equal(completion("hello @"), "");
  assert.equal(completion("hello @Bo"), "bo");
  assert.equal(completion("hello @Bo "), undefined);
});

test("a folded, offscreen or filtered post stays unread, including over a later acknowledgement and reload", async () => {
  const rooms = new Rooms([], { changed() {}, notify() {} });
  const { id } = await rooms.create("demo", [{ id: "a", title: "Alice" }]);
  const post = async (text: string) => rooms.post(async () => {}, id, "a", text);
  await post("@human first");
  const displayed = roomsWatch.event.parse({ rooms: rooms.view() }).rooms[0];
  await post("@human concurrent");
  const seqs = displayed.messages.filter((m) => m.unreadMention).map((m) => m.seq);
  await rooms.markSeen(id, seqs);
  assert.equal(rooms.view()[0].mentions, 1);
  await post("plain post");
  await post("@human most recent");
  await rooms.markSeen(id, [4, 4, 3, 999]);
  await rooms.markSeen(id, [1]);
  assert.equal(rooms.byId(id).seen, 1);
  assert.deepEqual(rooms.byId(id).seenMentions, [4]);
  assert.equal(rooms.view()[0].mentions, 1);
  const next = new Rooms(parseState(JSON.stringify({ rooms: rooms.rooms })), { changed() {}, notify() {} });
  const legacy = roomsAct.input.parse({ type: "seen", roomId: id });
  assert.equal(legacy.type, "seen");
  await next.markSeen(id, legacy.seqs);
  assert.deepEqual(
    next
      .view()[0]
      .messages.filter((m) => m.unreadMention)
      .map((m) => m.seq),
    [2],
  );
  await next.markSeen(id, [2]);
  assert.equal(next.byId(id).seen, 4);
  assert.deepEqual(next.byId(id).seenMentions, []);
  assert.equal(next.view()[0].mentions, 0);
  assert.equal(roomsAct.input.safeParse({ type: "seen", roomId: id, seqs: [-1] }).success, false);
});

test("every counted mention can be opened even if it is older than the old 300-message window", async () => {
  const rooms = new Rooms([], { changed() {}, notify() {} });
  const { id } = await rooms.create("demo", [{ id: "a", title: "Alice" }]);
  for (let i = 0; i <= 300; i++) await rooms.post(async () => {}, id, "a", i === 0 ? "@human first" : "filler");
  const view = rooms.view()[0];
  assert.equal(view.mentions, 1);
  assert.equal(view.messages.filter(mentionsMe)[0].seq, 1);
  await rooms.markSeen(id, [1]);
  assert.equal(rooms.view()[0].mentions, 0);
});

test("visibility follows the rendered set and viewport, including long folded bodies", () => {
  const progress = new Map<number, Position>();
  const layout = new Map([
    [1, { y: 300, height: 80 }],
    [3, { y: 0, height: 100 }],
    [5, { y: 100, height: 100 }],
    [6, { y: 400, height: 600 }],
  ]);
  const view = { y: 0, height: 205 };
  assert.deepEqual(visibleMentions([mention(3), mention(1)], layout, view, new Set(), progress), [3]);
  assert.deepEqual(visibleMentions([mention(1), mention(2)], layout, view, new Set(), progress), []);
  assert.deepEqual(
    visibleMentions([mention(1), mention(5)], layout, { y: 150, height: 200 }, new Set(), progress),
    [],
  );
  const long = [{ ...mention(6), text: "paragraph ".repeat(150) + "@human" }];
  assert.deepEqual(visibleMentions(long, layout, { y: 400, height: 600 }, new Set(), progress), []);
  const expanded = new Set([6]);
  for (const y of [800, 400, 550, 700])
    assert.deepEqual(visibleMentions(long, layout, { y, height: 200 }, expanded, progress), []);
  assert.deepEqual(visibleMentions(long, layout, { y: 800, height: 200 }, expanded, progress), [6]);
});
