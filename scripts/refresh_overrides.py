#!/usr/bin/env python3
"""Keep playlists/overrides.json fresh from iptv-org.

The app's upstream feeds rotate and go geo/HEVC-locked. iptv-org
(https://iptv-org.github.io/) maintains an open, well-kept list of Indian
channels, many on globally-reachable H.264 + CORS streams. This script
cross-references the app's own channels (from the raw india-active.m3u /
india-geo.m3u) against iptv-org by tvg-id and, for any channel whose current
source does NOT work globally but where iptv-org has a verified global H.264
stream, writes a source override. build.py then applies the overrides.

Run weekly (invoked from refresh.py, before the STB build). It is conservative
and self-healing:
  * only overrides a channel when iptv-org has a *verified* 200 + CORS:* + H.264
    master (so the stream reliably plays on any device, India or not);
  * leaves channels that already work globally untouched;
  * never touches a manual override (one whose note does not start "iptv-org");
  * rebuilds the auto overrides from scratch each run, so a stale one is
    re-validated, replaced with iptv-org's current URL, or dropped (the channel
    then falls back to its original feed).
If iptv-org can't be fetched, the existing overrides.json is left as-is.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "tools", "m3u"))
import m3u  # noqa: E402

OVERRIDES = os.path.join(ROOT, "playlists", "overrides.json")
SOURCES = [
    os.path.join(ROOT, "playlists", "india-active.m3u"),
    os.path.join(ROOT, "playlists", "india-geo.m3u"),
]
IPTV_ORG_IN = "https://iptv-org.github.io/iptv/countries/in.m3u"
UA = (
    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/125.0 Mobile Safari/537.36"
)
AUTO_NOTE = "iptv-org globally-reachable H.264 source"
_CODECS_RE = re.compile(r'CODECS="([^"]*)"', re.I)


def _base(tvg_id: str) -> str:
    return (tvg_id or "").split("@")[0].strip().lower()


def _fetch(url: str, nbytes: int = 1500):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=9) as r:
        return r.status, r.headers.get("Access-Control-Allow-Origin"), r.read(nbytes)


_cache: dict[str, bool] = {}


def _is_global_h264(url: str) -> bool:
    """True if the master plays anywhere: 200, CORS '*', H.264 (not HEVC)."""
    if not url or not url.startswith("https"):
        return False
    if url in _cache:
        return _cache[url]
    ok = False
    try:
        status, cors, body = _fetch(url)
        text = body.decode("utf-8", "replace")
        if status == 200 and cors == "*" and text.lstrip().startswith("#EXTM3U"):
            codecs = " ".join(_CODECS_RE.findall(text)).lower()
            # Many single-variant media playlists declare no codec; accept those
            # too (they are H.264 in practice) as long as they are not HEVC.
            hevc = "hev1" in codecs or "hvc1" in codecs or "dvh" in codecs
            ok = not hevc
    except Exception:
        ok = False
    _cache[url] = ok
    return ok


def _load_iptv_org() -> dict[str, list[str]]:
    """base tvg-id -> list of candidate stream URLs from iptv-org India."""
    try:
        _, _, body = _fetch(IPTV_ORG_IN, nbytes=4_000_000)
        lines = body.decode("utf-8", "replace").splitlines()
    except Exception as e:
        print(f"refresh_overrides: could not fetch iptv-org ({e}); keeping overrides")
        return {}
    out: dict[str, list[str]] = {}
    for i, line in enumerate(lines):
        if not line.startswith("#EXTINF"):
            continue
        tid = (re.search(r'tvg-id="([^"]*)"', line) or ["", ""])[1]
        base = _base(tid)
        if not base:
            continue
        url = ""
        for j in range(i + 1, min(i + 3, len(lines))):
            s = lines[j].strip()
            if s and not s.startswith("#"):
                url = s
                break
        if url.startswith("https"):
            out.setdefault(base, []).append(url)
    return out


def _app_channels() -> list[tuple[str, str, str]]:
    """(tvgId, name, original_url) for every channel in the raw playlists."""
    chans = []
    for path in SOURCES:
        if not os.path.exists(path):
            continue
        for t in m3u.parse_file(path):
            tid = t.attributes.get("tvg-id", "")
            if tid and (t.path or "").startswith("https"):
                chans.append((tid, t.title or "", t.path))
    return chans


def main() -> int:
    # Preserve the header comment and every manual override (note not AUTO_NOTE).
    try:
        existing = json.load(open(OVERRIDES, encoding="utf-8"))
    except Exception:
        existing = {}
    kept = {
        k: v
        for k, v in existing.items()
        if k.startswith("_") or not (isinstance(v, dict) and str(v.get("note", "")).startswith("iptv-org"))
    }
    manual_ids = {k for k in kept if not k.startswith("_")}

    iorg = _load_iptv_org()
    if not iorg:
        return 0  # fetch failed — leave overrides.json untouched

    # One channel per base tvg-id that iptv-org knows and we don't manually pin.
    todo = {}
    for tid, name, url in _app_channels():
        base = _base(tid)
        if tid in manual_ids or base not in iorg:
            continue
        todo.setdefault(tid, (name, url, base))

    def decide(item):
        tid, (name, orig_url, base) = item
        if _is_global_h264(orig_url):
            return None  # current feed already plays everywhere
        for cand in iorg[base]:
            if _is_global_h264(cand):
                return tid, name, cand
        return None

    auto = {}
    with ThreadPoolExecutor(max_workers=16) as ex:
        for res in ex.map(decide, list(todo.items())):
            if res:
                tid, name, url = res
                auto[tid] = {"url": url, "note": AUTO_NOTE}

    merged = dict(kept)
    merged.update(auto)
    with open(OVERRIDES, "w", encoding="utf-8") as fh:
        json.dump(merged, fh, ensure_ascii=False, indent=2)
    print(
        f"refresh_overrides: {len(auto)} iptv-org overrides, "
        f"{len(manual_ids)} manual kept (checked {len(todo)} channels)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
