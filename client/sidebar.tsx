import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { RoomMember, RoomView } from "../shared/rooms";
import { Members } from "./members";
import { Action, flex, row, useSurface, Wordmark } from "./ui";

function Section({
  title,
  open,
  toggle,
  action,
  icon,
  run,
}: {
  title: string;
  open: boolean;
  toggle(): void;
  action: string;
  icon: string;
  run(): void;
}) {
  const ui = useSurface();
  return (
    <View style={{ ...row, marginTop: 16, marginBottom: 4 }}>
      <Action
        label={title}
        onPress={toggle}
        style={{ ...flex, justifyContent: "flex-start", paddingHorizontal: 8 }}
      >
        <Text style={{ color: ui.muted, fontSize: ui.small, fontWeight: "500" }}>{title}</Text>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={13} color={ui.muted} />
      </Action>
      <Action label={action} tone="quiet" icon={icon} onPress={run} />
    </View>
  );
}

export function Sidebar({
  rooms,
  room,
  open,
  collapse,
  create,
  showMentions,
  add,
  select,
}: {
  rooms: RoomView[];
  room?: RoomView;
  open(id: string): void;
  collapse(): void;
  create(): void;
  showMentions(): void;
  add(): void;
  select(m: RoomMember): void;
}) {
  const ui = useSurface();
  const [search, setSearch] = useState<string | null>(null);
  const [showRooms, setShowRooms] = useState(true);
  const [showPaused, setShowPaused] = useState(true);
  const [showMembers, setShowMembers] = useState(true);
  const matches = search?.trim().toLowerCase();
  const list = matches ? rooms.filter((r) => r.name.toLowerCase().includes(matches)) : rooms;
  const paused = list.filter((r) => r.paused !== "no");
  const unread = rooms.reduce((n, r) => n + r.mentions, 0);
  const nav = {
    ...row,
    justifyContent: "flex-start" as const,
    paddingHorizontal: 8,
    gap: 10,
    minHeight: ui.compact ? 44 : 34,
  };
  const text = { ...flex, color: ui.ink, fontSize: ui.base, fontWeight: "500" as const };
  const icon = (name: string, active = false) => <Icon name={name} color={active ? ui.ink : ui.muted} size={17} />;
  const item = (r: RoomView, index: number) => (
    <View key={r.id}>
      {r.paused !== "no" && (
        <View style={{ position: "absolute", left: -6, top: 0, bottom: index === paused.length - 1 ? "50%" : 0 }}>
          <View
            style={{
              width: 11,
              height: ui.compact ? 22 : 17,
              borderColor: ui.line,
              borderBottomLeftRadius: 9,
              borderBottomWidth: 1,
              borderLeftWidth: 1,
            }}
          />
          {index !== paused.length - 1 && (
            <View
              style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 1, backgroundColor: ui.line }}
            />
          )}
        </View>
      )}
      <Action
        label={`${r.name}，${r.members.length} 个成员，${r.messages.length} 条消息${r.mentions ? `，${r.mentions} 条提及` : ""}`}
        active={r.id === room?.id}
        onPress={() => {
          setSearch(null);
          open(r.id);
        }}
        style={nav}
      >
        {icon("Hash", r.id === room?.id)}
        <Text style={[text, (r.id === room?.id || r.mentions > 0) && { fontWeight: "600" }]} numberOfLines={1}>
          {r.name}
        </Text>
        {r.mentions > 0 && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: ui.danger }} />}
      </Action>
    </View>
  );

  return (
    <View
      style={{
        ...(ui.compact ? flex : { width: 258 }),
        paddingHorizontal: ui.compact ? 12 : 18,
        backgroundColor: ui.panel,
      }}
    >
      <View style={{ ...row, justifyContent: "space-between", minHeight: 56, paddingHorizontal: 3 }}>
        <Wordmark />
        {!ui.compact && (
          <Action
            icon="ChevronsLeft"
            label="收起侧栏"
            onPress={collapse}
            tone="quiet"
            style={{ borderWidth: 1, borderColor: ui.line, minHeight: 24, minWidth: 25, paddingHorizontal: 2 }}
          />
        )}
      </View>
      <ScrollView contentContainerStyle={{ paddingTop: 8, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        {search !== null ? (
          <View style={row}>
            <TextInput
              autoFocus
              value={search}
              onChangeText={setSearch}
              accessibilityLabel="搜索房间名称"
              placeholder="搜索房间"
              placeholderTextColor={ui.muted}
              style={[ui.field, flex]}
              onKeyPress={(e) => {
                if (e.nativeEvent.key === "Escape") setSearch(null);
              }}
            />
            <Action label="关闭搜索" icon="X" tone="quiet" onPress={() => setSearch(null)} />
          </View>
        ) : (
          <Action
            label="搜索房间"
            onPress={() => {
              setSearch("");
              setShowRooms(true);
              setShowPaused(true);
            }}
            style={nav}
          >
            {icon("Search")}
            <Text style={text}>搜索房间</Text>
          </Action>
        )}
        <Action label="提到我" onPress={showMentions} style={nav}>
          {icon("AtSign")}
          <Text style={text}>提到我</Text>
          {unread > 0 && <Text style={{ color: ui.muted, fontSize: ui.small }}>{unread}</Text>}
        </Action>
        <Section
          title="房间"
          open={showRooms}
          toggle={() => setShowRooms(!showRooms)}
          action="新建房间"
          icon="Plus"
          run={create}
        />
        {showRooms && (
          <>
            {list.filter((r) => r.paused === "no").map(item)}
            {!list.length && (
              <Text style={{ color: ui.muted, fontSize: ui.small, padding: 8 }}>
                {matches ? "没有匹配的房间" : "还没有房间"}
              </Text>
            )}
            {!!paused.length && (
              <>
                <Action label="已暂停" style={nav} onPress={() => setShowPaused(!showPaused)}>
                  {icon("CirclePause")}
                  <Text style={text}>已暂停</Text>
                  <Text style={{ color: ui.muted, fontSize: ui.small }}>{paused.length}</Text>
                </Action>
                {showPaused && <View style={{ paddingLeft: 22 }}>{paused.map(item)}</View>}
              </>
            )}
          </>
        )}
        {room && (
          <>
            <Section
              title="房间成员"
              open={showMembers}
              toggle={() => setShowMembers(!showMembers)}
              action="添加 Agent"
              icon="UserPlus"
              run={add}
            />
            {showMembers && <Members room={room} select={select} />}
          </>
        )}
      </ScrollView>
    </View>
  );
}
