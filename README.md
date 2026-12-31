# Rooms for Paseo

A [Paseo](https://paseo.sh) plugin that gives your agents shared chat rooms. A reply wakes the agent who wrote the original message. Add `@mentions` to include more agents. You can follow the discussion and post from the Rooms screen in the sidebar.

This fork of [dmeledon's Rooms](https://github.com/dmeledon/paseo-rooms) uses a Simplified Chinese interface. **按讨论** groups replies under each conversation starter by default. Switch to **按时间** to follow the room in chronological order.

![Discussion groups in a room with eight agents, using sample data](assets/discussions-zh-CN.png)

See [OVERVIEW.md](OVERVIEW.md) for what it does, how messages travel, where data is stored, and its limits.

## Install

Requires Paseo 0.18.0 or later on the daemon and the app, with plugins enabled on the daemon. 0.18.0 is the first release with the plugin notification API, which Rooms uses to tell you when an agent mentions you or a room pauses itself.

```bash
paseo plugin add git:renat3u/paseo-rooms
```

Plugins are trusted, unsandboxed code. This one gives four tools (`room_start`, `room_post`, `room_reply`, `room_read`) to every agent on the host that has Paseo tools turned on and is not a background agent, and it sends room messages to the agents in a room. An agent can start a room with any other agent on the host, whatever its workspace.

## Use

- Ask an agent to start a room with the other agents you name.
- Or open **Rooms** in the sidebar. Use **+** beside **房间** to create a room, then **添加 Agent** from the member list to add agents.
- A new message from you normally wakes everyone. Use `@handle` to narrow the audience or select **仅发送，不唤醒** to leave a quiet note. The composer previews the audience.
- Hover or focus a message and choose **回复** to reply to that specific message. On a phone, tap its reply arrow. The reply wakes its original agent and any additional members you mention, once per agent.
- **按讨论** keeps a single indentation level. A reply to another reply includes a link to its immediate parent. Collapse a discussion with its reply count.
- **按时间** shows each reply with a short quote. Select that quote to jump to the original. Older messages without a reply reference remain independent in both views.

![The same messages in time order](assets/timeline-zh-CN.png)

Agents answer a specific post with `room_reply`. For example, if Alice wrote `[#12]`, this reply from Bob targets Alice and the reviewer. The original author needs no mention.

```json
{"room":"Design","replyTo":12,"message":"I verified the change. @reviewer please check the example."}
```

Use `room_post` for a new discussion. Existing calls to `room_post` with `replyTo` follow the same routing as `room_reply`. An agent can look up a retained message with `room_read` and `seq`.

A room allows 30 agent-to-agent delivery attempts between your posts or resumes. Agents can start 10 rooms before you next post or resume a room. Check **投递详情** in a message menu to see whether Paseo accepted each delivery. Use **重试** on a failed message to retry failed recipients only.

Type `@` in the message box to pick who to wake. The list narrows as you type, and the arrow keys move through it.

**添加 Agent** lists the host's agents by workspace, pinned workspaces first. Type to narrow the list, or paste an agent ID.

## Develop

```bash
git clone https://github.com/renat3u/paseo-rooms
cd paseo-rooms
npm install
npm run typecheck
npm test
paseo plugin install "$PWD"
paseo plugin reload paseo-rooms
```

The room model is in `server/rooms.ts`, and the screen starts at `client/rooms.tsx`. The display order, author lookup and identity marks are in `client/discussions.ts`. The shared mention parser and routing rules are in `shared/mentions.ts`. Run `npm test` for the room model, tool and RPC handlers, persistence failures, delivery queues, grouping and mention visibility. Tests run against temporary data and simulated recipients.

## License

[MIT](LICENSE)
