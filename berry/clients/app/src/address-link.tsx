import { useEffect } from "react"
import { StyleSheet, Text } from "react-native"
import type { AddressPiece } from "./address.ts"
import { spell } from "./address.ts"
import { useFaces } from "./face-context.ts"
import { color, font } from "./theme.ts"

/** THE ONE LINK OVER AN ADDRESS: its face — the glyph and name of what
 * the record holds there (entry.ts faceOf, the one classification), or
 * the machine's spelling `#<12 hex>` until the record is read — and a
 * markdown label the writer gave winning over the name. A tap opens the
 * value's own reader through the shell's one opener; a long press
 * inspects the block on `/memory`. A caller that hands its own opener (the
 * memory screen's own links) keeps it. Every projection draws an address
 * through here. */
export const AddressLink = ({ address, label, onOpen }: { address: string; label?: string; onOpen?: (address: string) => void }) => {
  const faces = useFaces()
  const face = faces?.faceOf(address)
  const unread = face === undefined || face.kind === "address"
  useEffect(() => {
    if (faces !== undefined && unread) faces.resolve(address)
  }, [faces, address, unread])
  const open = onOpen ?? faces?.open
  const text = label ?? (unread ? spell(address) : face.name)
  return (
    <Text
      style={[styles.link, !unread && styles.chip]}
      {...(open === undefined ? {} : { onPress: () => open(address), accessibilityRole: "link" as const })}
      {...(faces === undefined || onOpen !== undefined ? {} : { onLongPress: () => faces.inspect(address) })}
      {...(unread ? {} : { accessibilityLabel: `${face.name} \u2014 ${face.meta}` })}
    >
      {unread ? "" : `${face.glyph}\u2009`}
      {text}
    </Text>
  )
}

/** A text's pieces inline: words as they are, addresses as links. */
export const Pieces = ({ pieces, onOpen }: { pieces: readonly AddressPiece[]; onOpen?: (address: string) => void }) =>
  pieces.map((piece, at) =>
    piece.kind === "text" ? piece.text : <AddressLink key={at} address={piece.address} {...(piece.label === undefined ? {} : { label: piece.label })} {...(onOpen === undefined ? {} : { onOpen })} />,
  )

const styles = StyleSheet.create({
  link: { color: color.accent, fontFamily: font.mono },
  chip: { backgroundColor: color.fill, borderRadius: 4, paddingHorizontal: 3 },
})
