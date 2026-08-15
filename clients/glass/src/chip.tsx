import { Ionicons } from "@expo/vector-icons"
import { Pressable, StyleSheet, Text, View } from "react-native"

import type { FileKind } from "./entry"
import { color } from "../../packages/ui/theme"

/**
 * THE ONE OBJECT CHIP: every entity standing in the conversation — a
 * file, a presented page, a bundle, a spawned head — wears the same
 * compact form: icon, name, one meta line, an optional disclosure.
 * Kinds differ by icon and tint, NEVER by anatomy, so the feed reads
 * as objects of one family instead of ad-hoc strips and pills. Media
 * with a face of its own (an image, a video frame) stays a tile; every
 * faceless object is a chip.
 */
export const CHIP_ICON: Readonly<Record<FileKind | "closure" | "head" | "block", keyof typeof Ionicons.glyphMap>> = {
  image: "image-outline",
  video: "play-circle",
  audio: "musical-notes",
  pdf: "document-outline",
  file: "document-text-outline",
  page: "globe-outline",
  closure: "cube-outline",
  head: "git-branch-outline",
  block: "git-commit-outline",
}

/** plain — an inert object; accent — a live or open one (a presented
 * page, an open head); bundle — the closure family. */
export type ChipTint = "plain" | "accent" | "bundle"

const ICON_COLOR: Readonly<Record<ChipTint, string>> = {
  plain: color.inkSecondary,
  accent: color.accent,
  bundle: color.bundle,
}

export const ObjectChip = ({
  icon,
  name,
  meta,
  tint = "plain",
  disclosure,
  onPress,
  accessibilityLabel,
}: {
  icon: keyof typeof Ionicons.glyphMap
  name: string
  meta?: string
  tint?: ChipTint
  /** A chip that toggles something open states which way it stands. */
  disclosure?: "open" | "closed"
  onPress?: () => void
  accessibilityLabel: string
}) => (
  <Pressable
    accessibilityLabel={accessibilityLabel}
    disabled={onPress === undefined}
    onPress={onPress}
    style={[styles.chip, tint === "accent" && styles.chipAccent, tint === "bundle" && styles.chipBundle]}
  >
    <Ionicons name={icon} size={16} color={ICON_COLOR[tint]} />
    <View style={styles.text}>
      <Text style={styles.name} numberOfLines={1}>
        {name}
      </Text>
      {meta !== undefined && (
        <Text style={styles.meta} numberOfLines={1}>
          {meta}
        </Text>
      )}
    </View>
    {disclosure !== undefined && <Ionicons name={disclosure === "open" ? "chevron-down" : "chevron-forward"} size={12} color={color.grip} />}
  </Pressable>
)

const styles = StyleSheet.create({
  chip: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: 280,
  },
  chipAccent: { backgroundColor: color.accentFill, borderColor: color.accentEdge },
  chipBundle: { backgroundColor: color.bundleFill, borderColor: color.bundleFill },
  text: { flexShrink: 1 },
  name: { fontSize: 13, fontWeight: "600", color: color.ink },
  meta: { fontSize: 11, color: color.inkMuted, marginTop: 1 },
})
