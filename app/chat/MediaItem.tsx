// Media on the feed: the addresses the machine's labels name, fetched
// THROUGH the blob door (Bearer rides — an <img src> could not carry it)
// and drawn inline. One item knows how to draw ONE ref; MediaGroup below
// composes many into the attachment layout: pictures and videos as
// TILES (a 2-column grid when several, one large tile when alone),
// audio as a full-width player row, a document as a named card — the
// filename the sender gave leads wherever a pixel preview cannot. A
// blob the plane no longer holds degrades to its chip — the label
// already says what it was.
import React, { memo, useEffect, useState } from 'react';
import { Image, Text, View } from 'react-native';
import type { Theme } from '../theme';
import type { BubbleMedia } from './feed';
import { blobUri } from '../lib/media';

type Client = { blob(ref: string): Promise<globalThis.Blob | null> };

// the three kinds the feed draws inline; anything else is a named card
const playable = (mediaType: string) =>
    mediaType.startsWith('image/') || mediaType.startsWith('audio/') || mediaType.startsWith('video/');
// what tiles: a picture or a moving picture — audio has no face and
// rides full-width, a document is its card
const tiles = (mediaType: string) => mediaType.startsWith('image/') || mediaType.startsWith('video/');

// memo: the feed re-renders on every stream flush; a media row's props
// change only when its bubble does — everything else is wasted paint.
export const MediaItem = memo(function MediaItem({ client, media, T, tile = false }: { client: Client | null; media: BubbleMedia; T: Theme; tile?: boolean }) {
    const [uri, setUri] = useState<string | null>(null);
    const [gone, setGone] = useState(false);
    useEffect(() => {
        // Reset first: this effect re-runs on every reconnect (the wire's
        // client is a fresh identity), and a stale uri must not render
        // through the refetch window. The uri itself comes from the
        // page-lifetime cache (lib/media) and is NEVER revoked — a ref is a
        // content address, the URL stays valid for the document's life.
        // Both halves are load-bearing (measured live: a server restart left
        // every media bubble pointing at a revoked blob: URL, and the feed
        // retried the same corpses on every re-render — an
        // ERR_FILE_NOT_FOUND flood the console could not climb out of).
        setUri(null);
        setGone(false);
        if (client === null || !playable(media.media_type)) return;
        let alive = true;
        blobUri(client, media.ref).then(
            got => {
                if (!alive) return;
                if (got === null) setGone(true);
                else setUri(got);
            },
            () => {
                // a transient fault (the server mid-restart): the cache kept
                // nothing, so the next mount or reconnect retries
                if (alive) setGone(true);
            },
        );
        return () => {
            alive = false;
        };
    }, [client, media.ref, media.media_type]);
    // gone WINS over uri — belt to the reset's braces: a player must never
    // draw an address the effect has already given up on.
    if (gone) {
        return <Text style={T.styles.mediaChip}>{`∅ ${media.name ?? media.ref.slice(0, 18) + '…'} — the blob plane does not hold it`}</Text>;
    }
    if (uri !== null) {
        if (media.media_type.startsWith('image/'))
            return <Image source={{ uri }} style={tile ? T.styles.mediaTile : T.styles.mediaImage} resizeMode="cover" />;
        // audio/video ride the web elements (react-native-web) — the same
        // controls the Artifacts panel draws; a chat is a place to hear/see.
        // Every player box is FIXED-SIZE and identical to its skeleton
        // below: a late-arriving byte must never change a row's height —
        // height changes above the reader shove the whole feed (the scroll
        // jump, measured live on every image that finished loading).
        if (media.media_type.startsWith('video/'))
            return React.createElement('video', {
                src: uri,
                controls: true,
                style: tile ? { width: 148, height: 148, objectFit: 'cover', borderRadius: 10 } : { width: 260, height: 195, objectFit: 'contain', borderRadius: 10 },
            });
        if (media.media_type.startsWith('audio/'))
            return (
                <View style={T.styles.mediaRow}>
                    {media.name ? <Text style={T.styles.mediaName}>🎵 {media.name}</Text> : null}
                    {React.createElement('audio', { src: uri, controls: true, style: { width: '100%', height: 32 } })}
                </View>
            );
    }
    // A still-loading PLAYER holds its final box as a quiet skeleton — the
    // exact dimensions the loaded player will paint into, so the swap is
    // pixel-neutral and the feed never reflows under the reader.
    if (playable(media.media_type)) {
        if (tiles(media.media_type)) return <View style={tile ? T.styles.mediaTile : T.styles.mediaImage} />;
        return (
            <View style={T.styles.mediaRow}>
                {media.name ? <Text style={T.styles.mediaName}>🎵 {media.name}</Text> : null}
                <View style={{ height: 32 }} />
            </View>
        );
    }
    // a document: a NAMED card — the filename the sender gave is what a
    // human recognizes; the type and the address's head stay as quiet
    // provenance. Stable from first paint: a document never swaps shape.
    return (
        <View style={T.styles.docCard}>
            <Text style={T.styles.docIcon}>📄</Text>
            <View style={T.styles.docBody}>
                <Text style={T.styles.docName} numberOfLines={1}>
                    {media.name ?? media.ref.slice(0, 18) + '…'}
                </Text>
                <Text style={T.styles.docMeta}>{media.media_type}</Text>
            </View>
        </View>
    );
});

// The attachment layout — ONE composer for however many refs a bubble
// carries: picture/video tiles wrap into a 2-column grid when several
// (one large tile when alone); audio rows and document cards take their
// own full-width lines beneath. The sender's words are NOT here — the
// text rides its own pill beside this group (ChatFeed), so a wordless
// attachment is just its tiles and a captioned one is tiles + the words.
export const MediaGroup = memo(function MediaGroup({ client, media, T }: { client: Client | null; media: readonly BubbleMedia[]; T: Theme }) {
    const tiled = media.filter(m => tiles(m.media_type));
    const rows = media.filter(m => !tiles(m.media_type));
    return (
        <View style={T.styles.mediaGroup}>
            {tiled.length > 0 && (
                <View style={T.styles.mediaGrid}>
                    {tiled.map(m => (
                        <MediaItem key={m.ref} client={client} media={m} T={T} tile={tiled.length > 1} />
                    ))}
                </View>
            )}
            {rows.map(m => (
                <MediaItem key={m.ref} client={client} media={m} T={T} />
            ))}
        </View>
    );
});
