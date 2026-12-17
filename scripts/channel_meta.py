#!/usr/bin/env python3
"""Per-channel language and genre data from the iptv-org database.

The weekly refresh writes playlists/channel-meta.json from the iptv-org API so
webstb/build.py can file each channel under the language it broadcasts in and
the genres iptv-org lists for it, instead of guessing from the name. Only the
channels in our source pool are kept, so the file stays small.

    python scripts/channel_meta.py      # refresh the file for the current pool

Format:
    {"channels": {"ZeeTV.in": {"langs": ["Hindi"], "cats": ["Entertainment"]}},
     "feeds":    {"Chan.in@Feed": ["Tamil"]}}   # only feeds that differ
"""

import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "playlists", "channel-meta.json")
API = "https://iptv-org.github.io/api"

# iptv-org language names that differ from the names the app uses.
LANG_NAMES = {"pan": "Punjabi", "ori": "Odia", "ory": "Odia", "kok": "Konkani",
              "msa": "Malay", "zlm": "Malay"}


def _lang_name(code, names):
    if code in LANG_NAMES:
        return LANG_NAMES[code]
    name = names.get(code, "")
    return re.sub(r"\s*\(.*?\)", "", name).strip()


def _list(v):
    if isinstance(v, list):
        return v
    return [x for x in (v or "").split(";") if x]


def build_meta(tvg_ids, channels, feeds, languages, categories):
    """tvg_ids: iterable of tvg-id strings ("Chan.cc@Feed" or "Chan.cc").
    channels/feeds/languages/categories: iptv-org API records (dicts)."""
    lang_names = {l["code"]: l["name"] for l in languages}
    cat_names = {c["id"]: c["name"] for c in categories}
    wanted = {t.split("@", 1)[0] for t in tvg_ids if t}

    def langs(codes):
        out = []
        for c in _list(codes):
            if c == "und":
                continue
            n = _lang_name(c, lang_names)
            if n and n not in out:
                out.append(n)
        return out

    main_langs, feed_langs = {}, {}
    for f in feeds:
        ch = f.get("channel")
        if ch not in wanted:
            continue
        ls = langs(f.get("languages"))
        feed_langs[f"{ch}@{f.get('id')}"] = ls
        is_main = f.get("is_main") in (True, "TRUE", "true", 1)
        if is_main or ch not in main_langs:
            main_langs[ch] = ls

    out_ch = {}
    for c in channels:
        cid = c.get("id")
        if cid not in wanted:
            continue
        cats = [cat_names.get(x, x.title()) for x in _list(c.get("categories"))]
        out_ch[cid] = {"langs": main_langs.get(cid, []), "cats": cats}

    wanted_feeds = {t for t in tvg_ids if t and "@" in t}
    return {
        "channels": dict(sorted(out_ch.items())),
        # only feeds whose language differs from the channel's main feed
        "feeds": {k: v for k, v in sorted(feed_langs.items())
                  if k in wanted_feeds and v and v != main_langs.get(k.split("@", 1)[0])},
    }


def fetch_api():
    import requests

    data = {}
    for name in ("channels", "feeds", "languages", "categories"):
        r = requests.get(f"{API}/{name}.json", timeout=60)
        r.raise_for_status()
        data[name] = r.json()
    return data


def tvg_ids_of(path):
    txt = open(path, encoding="utf-8").read()
    return set(re.findall(r'tvg-id="([^"]+)"', txt))


def refresh(tvg_ids):
    """Fetch the iptv-org API and rewrite channel-meta.json. On any failure the
    previous file is kept, so a flaky API never wipes the languages/genres."""
    try:
        d = fetch_api()
    except Exception as exc:  # noqa: BLE001
        print(f"  ! channel meta not refreshed ({type(exc).__name__}); keeping old file")
        return False
    meta = build_meta(tvg_ids, d["channels"], d["feeds"], d["languages"], d["categories"])
    if not meta["channels"]:
        print("  ! channel meta came back empty; keeping old file")
        return False
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"Channel meta: {len(meta['channels'])} channels, {len(meta['feeds'])} feeds")
    return True


if __name__ == "__main__":
    ids = tvg_ids_of(os.path.join(ROOT, "playlists", "india.m3u"))
    sys.exit(0 if refresh(ids) else 1)
