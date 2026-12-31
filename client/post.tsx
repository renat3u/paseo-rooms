import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { memo, useState } from "react";
import { Platform, Pressable, Text, View, type TextStyle } from "react-native";
import { HUMAN, scanMentions } from "../shared/mentions";
import { longPost } from "./visibility";
import type { RoomMember, RoomMessage, RoomView } from "../shared/rooms";
import { author, dayKey, excerpt, type Row, sender } from "./discussions";
import { Action, Badge, flex, row, useSurface } from "./ui";

// Leave code, links and richer formatting to Paseo. A short plain post can
// highlight individual mentions with the same type scale as the chat.
const RichText = memo(function RichText({ text }: { text: string }) {
  const ui = useSurface();
  const spans = scanMentions(text).filter((m) => m.handle);
  const simple = text.replace(/`[^`\n]+`/g, "");
  if (/[\n\r`*~\\[\]<>]|(?:^|\s)_[^\s]|https?:\/\/|^(?:#|>|- |\d+\. )/.test(simple)) {
    let markdown = "";
    let start = 0;
    for (const token of spans) {
      if (token.handle !== HUMAN) continue;
      markdown += text.slice(start, token.start) + "**" + text.slice(token.start, token.end) + "**";
      start = token.end;
    }
    return <Markdown>{markdown + text.slice(start)}</Markdown>;
  }
  const code: TextStyle = {
    color: ui.ink,
    fontFamily: Platform.OS === "android" ? "monospace" : "Menlo",
    backgroundColor: ui.hover,
    fontSize: ui.small,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  };
  const plain = (part: string, index: number) =>
    part.split(/(`[^`\n]*`)/g).map((s, i) =>
      i % 2 ? (
        <Text key={`${index}-${i}`} style={code}>
          {s.slice(1, -1)}
        </Text>
      ) : (
        s
      ),
    );
  return (
    <Text
      selectable
      style={{ color: ui.ink, fontSize: ui.compact ? ui.base : ui.base + 1, lineHeight: ui.base + 9 }}
    >
      {spans.map(({ start, end, handle }, index) => [
        ...plain(text.slice(spans[index - 1]?.end ?? 0, start), index),
        <Text
          key={start}
          style={{
            fontWeight: "600",
            backgroundColor: handle === HUMAN ? "rgba(236,162,41,0.22)" : undefined,
          }}
        >
          {text.slice(start, end)}
        </Text>,
      ])}
      {plain(text.slice(spans.at(-1)?.end ?? 0), spans.length)}
    </Text>
  );
});

function Body({ message, expanded, toggle }: { message: RoomMessage; expanded: boolean; toggle(): void }) {
  const ui = useSurface();
  const { text } = message;
  const long = longPost(text);
  const preview = long && !expanded ? text.slice(0, 520).split("\n", 10).join("\n").trimEnd() + "…" : text;
  return (
    <View style={{ marginTop: 4 }}>
      <RichText text={preview} />
      {long && (
        <Action
          icon={expanded ? "ChevronUp" : "ChevronDown"}
          tone="quiet"
          text
          label={expanded ? "收起正文" : `展开全文（${text.length} 字符）`}
          onPress={toggle}
          style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
        />
      )}
    </View>
  );
}

function stamp(at: string) {
  const date = new Date(at);
  const time = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return dayKey(date) === dayKey(new Date()) ? time : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

type Props = {
  item: Row;
  room: RoomView;
  collapsed: boolean;
  highlighted: boolean;
  onToggle(): void;
  expanded: boolean;
  onExpand(): void;
  retry(): void;
  onJump(seq: number): void;
  onReply(): void;
  onMore(): void;
  onMember(m: RoomMember): void;
  onPosition(y: number, height: number): void;
};

export function Post({
  item,
  room,
  collapsed,
  highlighted,
  onToggle,
  expanded,
  onExpand,
  retry,
  onJump,
  onReply,
  onMore,
  onMember,
  onPosition,
}: Props) {
  const ui = useSurface();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const alwaysVisible = ui.compact || Platform.OS !== "web";
  const { message, parent, root, replies, last } = item;
  const { seq, kind, replyTo } = message;
  const child = root !== seq;
  const member = sender(room, message);
  const title = author(room, message);
  const indent = ui.compact ? 30 : 39;
  const gap = ui.compact ? 9 : 12;
  const top = child ? (ui.compact ? 18 : 23) : ui.compact ? 16 : 19;
  const detail = { color: ui.muted, fontSize: ui.caption };
  const control = { minHeight: ui.compact ? 28 : 24, minWidth: 26, paddingHorizontal: 4 };
  const link = {
    borderColor: ui.muted,
    opacity: 0.3,
    position: "absolute" as const,
    left: 13,
    borderLeftWidth: 1,
  };
  const failed = message.failed?.length ? (
    <Action
      label={`重试消息 #${seq} 的失败投递`}
      tone="danger"
      onPress={retry}
      disabled={room.paused !== "no"}
      style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
    >
      <Text style={{ ...detail, color: ui.danger, flexShrink: 1 }}>
        {message.failed.map((h) => "@" + h).join("、")} 投递失败 · {room.paused === "no" ? "重试" : "恢复后可重试"}
      </Text>
    </Action>
  ) : null;
  if (kind === "system") {
    return (
      <View
        style={{ ...row, gap: 8, paddingVertical: 8, paddingHorizontal: 3 }}
        onLayout={(e) => onPosition(e.nativeEvent.layout.y, e.nativeEvent.layout.height)}
      >
        <Icon name="Info" color={ui.muted} size={14} />
        <Text selectable style={{ ...detail, ...flex, lineHeight: ui.base + 5 }}>
          {message.text}
        </Text>
        {failed}
        <Text style={detail}>{stamp(message.at)}</Text>
      </View>
    );
  }
  return (
    <View
      onLayout={(e) => onPosition(e.nativeEvent.layout.y, e.nativeEvent.layout.height)}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap,
        borderTopWidth: child ? 0 : 1,
        borderColor: ui.line,
        paddingLeft: child ? indent : 0,
        paddingTop: top,
        paddingBottom: !last && !collapsed ? 0 : ui.compact ? 14 : 16,
        backgroundColor: highlighted ? ui.panel : undefined,
      }}
    >
      {child ? (
        <>
          {!last && <View style={{ ...link, top: 0, bottom: 0 }} />}
          <View
            style={{
              ...link,
              top: 0,
              height: top + 12,
              width: indent - 19,
              borderBottomWidth: 1,
              borderBottomLeftRadius: 12,
            }}
          />
        </>
      ) : replies > 0 && !collapsed ? (
        <View style={{ ...link, top: top + 34, bottom: 0 }} />
      ) : null}
      <Badge
        id={kind === "human" ? null : (message.agentId ?? member?.agentId ?? message.from)}
        size={child ? 24 : 27}
      />
      <View style={flex}>
        <View style={{ ...row, gap: 9, minHeight: 24 }}>
          <Pressable
            accessibilityRole={member ? "button" : undefined}
            accessibilityLabel={member ? `成员 @${member.handle} 的操作` : title}
            disabled={!member}
            style={{ flexShrink: 1 }}
            onPress={() => member && onMember(member)}
          >
            <Text
              style={{ color: ui.ink, fontWeight: "600", fontSize: ui.base + 1, letterSpacing: -0.2 }}
              numberOfLines={1}
            >
              {title}
            </Text>
          </Pressable>
          <Text style={detail}>{stamp(message.at)}</Text>
          <View
            style={{ ...row, marginLeft: "auto", gap: 3, opacity: alwaysVisible || hovered || focused ? 1 : 0 }}
          >
            <Action
              icon="Reply"
              label={`回复 ${title} 的消息 #${seq}`}
              tone="quiet"
              style={control}
              onPress={onReply}
              onFocusChange={setFocused}
            >
              {!ui.compact && <Text style={detail}>回复</Text>}
            </Action>
            <Action
              icon="Ellipsis"
              label={`消息 #${seq} 的更多操作`}
              tone="quiet"
              style={control}
              onPress={onMore}
              onFocusChange={setFocused}
            />
          </View>
        </View>
        {replyTo !== undefined && (!child || replyTo !== root) && (
          <Pressable
            style={{ ...row, gap: 7, marginTop: 4, minHeight: 20 }}
            accessibilityRole="button"
            accessibilityLabel={`查看原消息 #${replyTo}`}
            disabled={!parent}
            onPress={() => onJump(replyTo)}
          >
            <Icon name="CornerDownRight" size={14} color={ui.muted} />
            {parent ? (
              <>
                <Text numberOfLines={1} style={{ ...detail, fontWeight: "600", maxWidth: "40%" }}>
                  {author(room, parent)}
                </Text>
                <Text style={{ ...detail, flexShrink: 1 }} numberOfLines={1}>
                  {excerpt(parent)}
                </Text>
                <Icon name="ArrowUpRight" size={13} color={ui.muted} />
              </>
            ) : (
              <Text style={detail}>原消息 #{replyTo} 已超出显示范围</Text>
            )}
          </Pressable>
        )}
        <Body message={message} expanded={expanded} toggle={onExpand} />
        {failed}
        {replies > 0 && (
          <Action
            label={`${collapsed ? "展开" : "收起"} ${replies} 条回复`}
            onPress={onToggle}
            style={{ alignSelf: "flex-start", paddingHorizontal: 0, marginTop: 7, minHeight: 24 }}
          >
            <Text style={{ ...detail, fontSize: ui.small }}>{replies} 条回复</Text>
            <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} color={ui.muted} size={13} />
          </Action>
        )}
      </View>
    </View>
  );
}
