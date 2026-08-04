#!/usr/bin/env python3
"""Recall by meaning over the whole tape. Args as env: QUERY, K, BY, BEFORE.

Queries the recall indexer — a projection service tailing the tape beside
this machine (RECALL_URL, default http://127.0.0.1:7787). Returns a page
of ADDRESSES with glimpses: recall returns addresses, the tape returns
content — follow with sys_read on the hits that matter.
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


def main():
    url = os.environ.get("RECALL_URL", "http://127.0.0.1:7787").rstrip("/")
    query = os.environ.get("QUERY", "").strip()
    if not query:
        print("recall needs \"query\" — what to find, by meaning")
        return 1
    params = {"q": query}
    for env, name in (("K", "k"), ("BY", "by"), ("BEFORE", "before")):
        v = os.environ.get(env, "").strip()
        if v:
            params[name] = v
    try:
        with urllib.request.urlopen(
            f"{url}/search?{urllib.parse.urlencode(params)}", timeout=20
        ) as r:
            data = json.load(r)
    except (urllib.error.URLError, OSError) as e:
        # The fault states the true cause, read off the error's SHAPE: a
        # refused connection means nobody listens; a timeout means the
        # service lives but answers slowly (a busy embedder) — collapsing
        # the two once sent the reader fixing a service that was running.
        reason = getattr(e, "reason", e)
        if isinstance(reason, TimeoutError) or "timed out" in str(reason):
            print(
                f"the recall index at {url} is answering too slowly (timed out) — "
                "the embedder behind it is likely busy; ask again in a moment, or "
                "sys_read by address meanwhile."
            )
        elif isinstance(reason, ConnectionRefusedError):
            print(
                f"nothing listens at {url} — the indexer service is not running "
                "beside this machine; recall degrades to sys_read by address until it is."
            )
        else:
            print(f"the recall index at {url} failed ({reason}) — recall degrades to sys_read by address.")
        return 1
    if "error" in data:
        print(f"recall failed: {data['error']}")
        return 1
    hits = data.get("hits", [])
    if not hits:
        print("no hits — the tape holds nothing near this meaning (or the index is young)")
    for h in hits:
        print(f"[{h['at']}] {h['type']} by {h['by']} #{h['pos']} ({h['score']:.2f}) — {h['glimpse']}")
    blocks, indexed = data.get("blocks", 0), data.get("indexed", 0)
    print(f"\n(index: {indexed} chunks over {blocks} blocks, embedder {data.get('embedder', '?')};"
          " sys_read a hit's address for the full content)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
