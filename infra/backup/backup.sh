#!/bin/sh
# The backup loop: dated tars of the archive volume, written atomically
# (.partial -> rename), pruned past BACKUP_KEEP_DAYS. The journal is
# append-only, so a live tar is coherent up to its torn tail — exactly
# the crash the replay already forgives.
#
# HONESTY (the shred lesson, the reference stack's RFC-0054): if a keys
# directory exists (store-shred mounted), it is INCLUDED by default —
# a backup without keys cannot restore content, but a backup WITH keys
# extends every destroyed item's life by the backup's retention. An
# operator who shreds sets BACKUP_KEYS=no and accepts that a restore
# resurrects tombstones, not text. Retention IS shred latency: keep
# BACKUP_KEEP_DAYS as short as recovery allows. With SHRED_KEK set the
# keys in the tar are themselves ciphertext — the backup alone holds
# nothing, but holder-of-backup-plus-KEK still resurrects, so the
# latency arithmetic stands.
set -eu
: "${BACKUP_DIR:=/backups}"
: "${BACKUP_INTERVAL_S:=86400}"
: "${BACKUP_KEEP_DAYS:=14}"
: "${BACKUP_KEYS:=yes}"
# Space-separated postgres:// URLs dumped beside the tars each cycle —
# the identity database and, when the gateway ledger rides postgres,
# the money. Needs pg_dump on the image (the postgres image carries it).
: "${BACKUP_PG_URLS:=}"

while true; do
    stamp=$(date -u +%Y%m%dT%H%M%SZ)
    partial="$BACKUP_DIR/ratchet-$stamp.tar.gz.partial"
    if [ "$BACKUP_KEYS" = "yes" ]; then
        tar -czf "$partial" -C /data . 2>/dev/null || true
    else
        tar -czf "$partial" -C /data --exclude='./keys' . 2>/dev/null || true
    fi
    if [ -s "$partial" ]; then
        mv "$partial" "$BACKUP_DIR/ratchet-$stamp.tar.gz"
        echo "backup: ratchet-$stamp.tar.gz"
    else
        rm -f "$partial"
        echo "backup: failed at $stamp" >&2
    fi
    # The provisioning files (accounts, plans, topups) bind money to
    # machines; when a /shared mount stands (the cloud stack), it rides
    # its own dated tar beside the archive's — losing it un-keys every
    # machine's wallet and reverts every paid plan.
    if [ -d /shared ]; then
        spartial="$BACKUP_DIR/shared-$stamp.tar.gz.partial"
        if tar -czf "$spartial" -C /shared . 2>/dev/null && [ -s "$spartial" ]; then
            mv "$spartial" "$BACKUP_DIR/shared-$stamp.tar.gz"
            echo "backup: shared-$stamp.tar.gz"
        else
            rm -f "$spartial"
            echo "backup: shared failed at $stamp" >&2
        fi
    fi
    for url in $BACKUP_PG_URLS; do
        db=$(printf '%s' "$url" | sed 's|.*/||; s|?.*||')
        pgpartial="$BACKUP_DIR/pg-$db-$stamp.sql.gz.partial"
        if pg_dump "$url" 2>/dev/null | gzip > "$pgpartial" && [ -s "$pgpartial" ]; then
            mv "$pgpartial" "$BACKUP_DIR/pg-$db-$stamp.sql.gz"
            echo "backup: pg-$db-$stamp.sql.gz"
        else
            rm -f "$pgpartial"
            echo "backup: pg dump failed for $db at $stamp" >&2
        fi
    done
    find "$BACKUP_DIR" -name 'ratchet-*.tar.gz' -mtime +"$BACKUP_KEEP_DAYS" -delete 2>/dev/null || true
    find "$BACKUP_DIR" -name 'shared-*.tar.gz' -mtime +"$BACKUP_KEEP_DAYS" -delete 2>/dev/null || true
    find "$BACKUP_DIR" -name 'pg-*.sql.gz' -mtime +"$BACKUP_KEEP_DAYS" -delete 2>/dev/null || true
    find "$BACKUP_DIR" -name '*.partial' -mmin +120 -delete 2>/dev/null || true
    sleep "$BACKUP_INTERVAL_S"
done
