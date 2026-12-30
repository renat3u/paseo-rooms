import { usePaseo } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { RoomMember, RoomView } from "../shared/rooms";
import { displayName } from "./discussions";
import { type Act, Action, Badge, flex, MemberLine, row, useSurface } from "./ui";

type Page = { limit: number; cursor?: string };

async function everyPage<T>(
  fetch: (page: Page) => Promise<{ entries: T[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  do {
    const result = await fetch(cursor ? { limit: 200, cursor } : { limit: 200 });
    all.push(...result.entries);
    cursor = result.pageInfo.hasMore ? result.pageInfo.nextCursor : null;
  } while (cursor);
  return all;
}

export function Members({ room, select }: { room: RoomView; select(m: RoomMember): void }) {
  const ui = useSurface();
  if (!room.members.length) return <Text style={{ padding: 8, color: ui.muted }}>还没有成员</Text>;
  return (
    <>
      {room.members.map((m) => (
        <MemberLine
          key={m.agentId}
          title={displayName(room, m)}
          member={m}
          action={`成员 @${m.handle}`}
          onPress={() => select(m)}
        />
      ))}
    </>
  );
}

export function AgentPicker({
  room,
  hostId,
  act,
  done,
}: {
  room: RoomView;
  hostId: string;
  act: Act;
  done(): void;
}) {
  const ui = useSurface();
  const paseo = usePaseo();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const agents = useQuery({
    queryKey: ["paseo-rooms", hostId, "agents"],
    async queryFn() {
      const [agentEntries, workspaces] = await Promise.all([
        everyPage((page) => paseo.agents.list({ page })),
        everyPage((page) => paseo.workspaces.list({ page })),
      ]);
      return {
        agents: agentEntries.map(({ agent }) => ({
          id: agent.id,
          title: agent.title ?? agent.id,
          workspaceId: agent.workspaceId ?? null,
        })),
        workspaces: workspaces.map((w) => ({
          id: w.id,
          label: w.title ?? w.name,
          project: w.projectCustomName ?? w.projectDisplayName,
          pinned: Boolean(w.pinnedAt),
        })),
      };
    },
  });
  const members = new Set(room.members.map((m) => m.agentId));
  const q = query.trim().toLowerCase();
  const known = new Set(agents.data?.workspaces.map((w) => w.id));
  const choices = (agents.data?.agents ?? [])
    .filter((a) => !members.has(a.id) && (a.title.toLowerCase().includes(q) || a.id.toLowerCase().startsWith(q)))
    .sort((a, b) => a.title.localeCompare(b.title));
  const groups = [
    ...(agents.data?.workspaces ?? [])
      .slice()
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.label.localeCompare(b.label)),
    { id: null, label: "其他 Agent", project: "", pinned: false },
  ]
    .map((workspace) => ({
      workspace,
      agents: choices.filter((a) =>
        workspace.id ? a.workspaceId === workspace.id : !known.has(a.workspaceId ?? ""),
      ),
    }))
    .filter((group) => group.agents.length > 0);
  const add = async (agentId: string) => {
    if (adding) return;
    setAdding(true);
    if (await act({ type: "addMember", roomId: room.id, agentId })) setQuery("");
    setAdding(false);
  };
  const byId = q && agents.isSuccess && choices.length === 0 ? query.trim() : null;
  return (
    <>
      <TextInput
        style={ui.field}
        value={query}
        onChangeText={setQuery}
        onSubmitEditing={() => {
          if (choices.length === 1) void add(choices[0].id);
          else if (byId) void add(byId);
        }}
        placeholder="搜索名称或粘贴 Agent ID"
        placeholderTextColor={ui.muted}
        accessibilityLabel="查找 Agent"
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        submitBehavior="submit"
        blurOnSubmit={false}
      />
      {agents.isPending && <Text style={{ color: ui.muted }}>正在加载…</Text>}
      {agents.isError && <Text style={{ color: ui.danger }}>{agents.error.message}</Text>}
      {agents.isSuccess && !q && !choices.length && (
        <Text style={{ color: ui.muted }}>所有 Agent 都已加入房间。</Text>
      )}
      <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled">
        {byId && <Action label={`按 ID 添加 ${byId}`} disabled={adding} onPress={() => void add(byId)} />}
        {groups.map(({ workspace, agents: inWorkspace }) => (
          <View key={workspace.id ?? "other"}>
            <View style={{ ...row, gap: 6, paddingVertical: 9 }}>
              {workspace.pinned && <Icon name="Pin" size={13} color={ui.muted} />}
              <Text style={{ color: ui.ink, fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
                {workspace.label}
                <Text style={{ color: ui.muted, fontWeight: "400" }}>{`  ${workspace.project ?? ""}`}</Text>
              </Text>
            </View>
            {inWorkspace.map((a) => (
              <Action
                key={a.id}
                label={`添加 ${a.title}`}
                disabled={adding}
                style={{ gap: 10, minHeight: 38 }}
                onPress={() => void add(a.id)}
              >
                <Badge id={a.id} size={20} />
                <Text numberOfLines={1} style={{ ...flex, color: ui.ink }}>
                  {a.title}
                </Text>
                <Text style={{ color: ui.muted, fontSize: ui.caption }}>{a.id.slice(0, 8)}</Text>
                <Icon name="Plus" size={15} color={ui.muted} />
              </Action>
            ))}
          </View>
        ))}
      </ScrollView>
      <Action tone="primary" label="完成" onPress={done} />
    </>
  );
}
