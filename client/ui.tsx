import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { createContext, type ReactNode, useContext } from "react";
import { Platform, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";
import type { z } from "zod";
import type { RoomMember, roomsAct } from "../shared/rooms";
import { badgeKey } from "./discussions";

export type Act = (input: z.input<typeof roomsAct.input>) => Promise<boolean>;
export const row: ViewStyle = { flexDirection: "row", alignItems: "center" };
export const flex: ViewStyle = { flex: 1, minWidth: 0 };

export function surface(theme: PluginTheme, compact: boolean, badges: ReadonlyMap<string, number>) {
  const c = theme.colors;
  // The earliest supported hosts provide colors but no text scale.
  const size = (theme as PluginTheme & { fontSize?: { base?: number } }).fontSize?.base ?? 14;
  const base = Math.max(13, size);
  return {
    compact,
    badges,
    pad: compact ? 16 : 28,
    base,
    small: base - 1,
    caption: base - 2,
    canvas: c.surface0,
    panel: c.surface1,
    hover: c.surface2,
    line: c.border,
    ink: c.foreground,
    muted: c.foregroundMuted,
    danger: c.statusDanger,
    accent: c.accent,
    field: {
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 8,
      backgroundColor: c.surface0,
      color: c.foreground,
      fontSize: base,
      paddingVertical: 9,
      paddingHorizontal: 11,
    } satisfies TextStyle,
  };
}

export const Surface = createContext<ReturnType<typeof surface> | null>(null);

export function useSurface() {
  const value = useContext(Surface);
  if (!value) throw new Error("Missing Rooms theme");
  return value;
}

// Only identity marks have fixed hues. Text and dividers follow the host's theme.
const colors = ["#2655db", "#303034", "#e9650d", "#14874a", "#7444ce", "#55647b", "#c73746", "#087f8e"];
const shapes = [
  "Terminal",
  "Layers",
  "PanelsTopLeft",
  "FlaskConical",
  "FileText",
  "Database",
  "ScanSearch",
  "Package",
  "Code",
  "GitBranch",
  "Braces",
  "BookOpen",
  "Box",
  "Globe",
  "Zap",
  "Boxes",
  "Shield",
  "Compass",
  "Command",
  "Wrench",
  "Cpu",
  "Radio",
  "FileCode",
  "Settings",
  "Feather",
  "Network",
  "PenTool",
  "ScrollText",
  "Puzzle",
  "Camera",
  "Gauge",
  "Cloud",
];

export function Badge({ id, size = 24 }: { id: string | null; size?: number }) {
  const ui = useSurface();
  const key = id ? (ui.badges.get(id) ?? badgeKey(id)) : 0;
  const human = id === null;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: human ? size / 2 : size * 0.26,
        backgroundColor: human ? ui.hover : colors[key % colors.length],
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        borderColor: human ? ui.line : "rgba(0,0,0,0.13)",
        borderWidth: 1,
      }}
    >
      {!human && (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 1,
            right: 1,
            height: 1,
            backgroundColor: "rgba(255,255,255,0.25)",
          }}
        />
      )}
      <Icon
        name={human ? "UserRound" : shapes[(key >>> 3) % shapes.length]}
        size={Math.round(size * 0.72)}
        color={human ? ui.ink : "#ffffff"}
      />
    </View>
  );
}

export function Wordmark() {
  const ui = useSurface();
  return (
    <View style={{ ...row, gap: 6 }}>
      <View style={{ width: 21, height: 21 }}>
        {Array.from({ length: 12 }, (_, i) => (
          <View
            key={i}
            style={{
              position: "absolute",
              top: 0,
              left: 9.3,
              height: 21,
              transform: [{ rotate: `${i * 30}deg` }],
            }}
          >
            <View style={{ height: 6.5, width: 2.35, backgroundColor: ui.ink }} />
          </View>
        ))}
      </View>
      <Text
        style={{
          color: ui.ink,
          fontFamily: Platform.OS === "android" ? "serif" : "Georgia",
          fontSize: ui.base + 8,
          letterSpacing: -0.7,
        }}
      >
        rooms
      </Text>
    </View>
  );
}

type ActionProps = {
  label: string;
  icon?: string;
  children?: ReactNode;
  onPress(): void;
  onFocusChange?(focused: boolean): void;
  active?: boolean;
  disabled?: boolean;
  tone?: "normal" | "quiet" | "danger" | "primary";
  style?: ViewStyle;
  text?: boolean;
};

export function Action({
  label,
  icon,
  children,
  onPress,
  onFocusChange,
  active,
  disabled,
  tone = "normal",
  style,
  text,
}: ActionProps) {
  const ui = useSurface();
  const color =
    tone === "primary"
      ? ui.canvas
      : tone === "danger"
        ? ui.danger
        : tone === "quiet" && !active
          ? ui.muted
          : ui.ink;
  const showText = text ?? (!icon && !children);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      onFocus={onFocusChange && (() => onFocusChange(true))}
      onBlur={onFocusChange && (() => onFocusChange(false))}
      hitSlop={3}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        ...row,
        justifyContent: "center",
        minHeight: ui.compact ? 36 : 32,
        gap: 7,
        minWidth: 30,
        borderRadius: 6,
        paddingHorizontal: showText ? 9 : 5,
        backgroundColor: tone === "primary" ? ui.ink : active || pressed || hovered ? ui.hover : undefined,
        opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
        ...style,
      })}
    >
      {icon && <Icon name={icon} color={color} size={17} />}
      {showText && (
        <Text
          numberOfLines={1}
          style={{ color, fontSize: ui.small, fontWeight: active ? "600" : "500", flexShrink: 1 }}
        >
          {label}
        </Text>
      )}
      {children}
    </Pressable>
  );
}

export function Sheet({
  title,
  onClose,
  children,
  error,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
  error?: string | null;
}) {
  const ui = useSurface();
  return (
    <Modal
      title={title}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Content>
        {!!error && <Text style={{ color: ui.danger }}>{error}</Text>}
        {children}
      </Modal.Content>
    </Modal>
  );
}

export function MemberLine({
  member,
  title,
  onPress,
  action,
}: {
  member: RoomMember;
  title?: string;
  onPress(): void;
  action: string;
}) {
  const ui = useSurface();
  return (
    <Action
      label={action}
      onPress={onPress}
      style={{ justifyContent: "flex-start", gap: 10, paddingHorizontal: 8, minHeight: ui.compact ? 42 : 36 }}
    >
      <Badge id={member.agentId} size={20} />
      <Text style={{ ...flex, color: ui.ink, fontSize: ui.base, fontWeight: "500" }} numberOfLines={1}>
        {title ?? member.title}
      </Text>
    </Action>
  );
}
