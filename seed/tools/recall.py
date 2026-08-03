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
        print(
            f"the recall index is not answering at {url} ({e}) — the indexer "
            "service is not running beside this machine; recall degrades to "
            "sys_read by address until it is."
        )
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
