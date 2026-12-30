import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { memo, useState } from "react";
import { Platform, Pressable, Text, View, type TextStyle } from "react-native";
import type { RoomMember, RoomMessage, RoomView } from "../shared/rooms";
import { author, dayKey, excerpt, type Row, sender } from "./discussions";
import { Action, Badge, flex, row, useSurface } from "./ui";

// Leave code, links and richer formatting to Paseo. A short plain post can
// highlight individual mentions with the same type scale as the chat.
const RichText = memo(function RichText({ text }: { text: string }) {
  const ui = useSurface();
  const simple = text.replace(/`[^`\n]+`/g, "");
  if (/[\n\r`*~\\[\]<>]|(?:^|\s)_[^\s]|https?:\/\/|^(?:#|>|- |\d+\. )/.test(simple)) {
    const markdown = text
      .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g)
      .map((s, i) => (i % 2 ? s : s.replace(/@human(?![a-z0-9-])/gi, "**$&**")))
      .join("");
    return <Markdown>{markdown}</Markdown>;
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
  return (
    <Text
      selectable
      style={{ color: ui.ink, fontSize: ui.compact ? ui.base : ui.base + 1, lineHeight: ui.base + 9 }}
    >
      {text.split(/(`[^`\n]*`|@[a-z0-9][a-z0-9-]*)/gi).map((part, i) => {
        if (!(i % 2)) return part;
        if (part[0] === "`")
          return (
            <Text key={i} style={code}>
              {part.slice(1, -1)}
            </Text>
          );
        return (
          <Text
            key={i}
            style={{
              fontWeight: "600",
              backgroundColor: part.toLowerCase() === "@human" ? "rgba(236,162,41,0.22)" : undefined,
            }}
          >
            {part}
          </Text>
        );
      })}
    </Text>
  );
});

function Body({ message, beforeResize }: { message: RoomMessage; beforeResize(): void }) {
  const ui = useSurface();
  const [expanded, setExpanded] = useState(false);
  const { text } = message;
  const long = text.length > 1400 || text.split("\n", 29).length > 28;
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
          onPress={() => {
            beforeResize();
            setExpanded(!expanded);
          }}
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
  beforeResize(): void;
  onJump(seq: number): void;
  onReply(): void;
  onMore(): void;
  onMember(m: RoomMember): void;
  onPosition(y: number): void;
};

export function Post({
  item,
  room,
  collapsed,
  highlighted,
  onToggle,
  beforeResize,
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
  if (kind === "system") {
    return (
      <View
        style={{ ...row, gap: 8, paddingVertical: 8, paddingHorizontal: 3 }}
        onLayout={(e) => onPosition(e.nativeEvent.layout.y)}
      >
        <Icon name="Info" color={ui.muted} size={14} />
        <Text selectable style={{ ...detail, ...flex, lineHeight: ui.base + 5 }}>
          {message.text}
        </Text>
        <Text style={detail}>{stamp(message.at)}</Text>
      </View>
    );
  }
  return (
    <View
      onLayout={(e) => onPosition(e.nativeEvent.layout.y)}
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
        <Body message={message} beforeResize={beforeResize} />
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
