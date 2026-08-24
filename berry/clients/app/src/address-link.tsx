import { StyleSheet, Text } from "react-native"
import type { AddressPiece } from "./address.ts"
import { spell } from "./address.ts"
import { color, font } from "./theme.ts"

/** THE ONE LINK OVER AN ADDRESS: the machine's spelling (`#<12 hex>`) or a
 * markdown label the writer gave, in the accent ink, a tap opening the
 * block on `/memory` — every projection draws an address through here. */
export const AddressLink = ({ address, label, onOpen }: { address: string; label?: string; onOpen?: (address: string) => void }) => (
  <Text style={styles.link} {...(onOpen === undefined ? {} : { onPress: () => onOpen(address), accessibilityRole: "link" as const })}>
    {label ?? spell(address)}
  </Text>
)

/** A text's pieces inline: words as they are, addresses as links. */
export const Pieces = ({ pieces, onOpen }: { pieces: readonly AddressPiece[]; onOpen?: (address: string) => void }) =>
  pieces.map((piece, at) =>
    piece.kind === "text" ? piece.text : <AddressLink key={at} address={piece.address} {...(piece.label === undefined ? {} : { label: piece.label })} {...(onOpen === undefined ? {} : { onOpen })} />,
  )

const styles = StyleSheet.create({
  link: { color: color.accent, fontFamily: font.mono },
})
