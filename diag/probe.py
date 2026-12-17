"""Diagnostic: deep-probe every stream in the app lineup plus Sun TV / Zee TV
pool candidates. Follows master -> first variant -> first segment and records
where it fails. Writes diag/probe.tsv. Temporary; not part of the pipeline."""
import base64, json, re, sys, time, concurrent.futures as cf
from urllib.parse import urljoin
import requests

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
H = {"User-Agent": UA, "Origin": "https://gnaidu05.github.io"}

def first_uri(text, base):
    for line in text.splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            return urljoin(base, line)
    return None

def acao(r):
    return "access-control-allow-origin" in {k.lower() for k in r.headers}

def token_exp(url):
    m = re.search(r"exp=(\d{9,})", url)
    if m:
        return int(m.group(1))
    m = re.search(r"(eyJ[\w-]+)\.(eyJ[\w-]+)\.", url)
    if m:
        try:
            p = m.group(2) + "=" * (-len(m.group(2)) % 4)
            return int(json.loads(base64.urlsafe_b64decode(p)).get("exp", 0)) or None
        except Exception:
            return None
    return None

def probe(url):
    out = {"stage": "", "status": "", "cors": "", "detail": ""}
    exp = token_exp(url)
    if exp and exp < time.time():
        out["detail"] = "token-expired"
    if "youtube.com" in url or "youtu.be" in url:
        out.update(stage="skip", detail="youtube")
        return out
    try:
        r = requests.get(url, headers=H, timeout=12, allow_redirects=True)
        out["status"] = str(r.status_code)
        out["cors"] = "y" if acao(r) else "n"
        if r.status_code != 200:
            out["stage"] = "manifest"; return out
        body = r.text[:200000]
        if "#EXTM3U" not in body:
            out["stage"] = "manifest"; out["detail"] += " not-hls"; return out
        media, base = body, r.url
        if "#EXT-X-STREAM-INF" in body:
            v = first_uri(body, r.url)
            r2 = requests.get(v, headers=H, timeout=12)
            if r2.status_code != 200 or "#EXTM3U" not in r2.text[:4000]:
                out.update(stage="variant", status=str(r2.status_code)); return out
            out["cors"] += "y" if acao(r2) else "n"
            media, base = r2.text, r2.url
        seg = first_uri(media, base)
        if not seg:
            out["stage"] = "ok"; out["detail"] += " no-segment-listed"; return out
        r3 = requests.get(seg, headers=dict(H, Range="bytes=0-1"), timeout=12, stream=True)
        st = r3.status_code; c = acao(r3); r3.close()
        out["cors"] += "y" if c else "n"
        if st not in (200, 206):
            out.update(stage="segment", status=str(st)); return out
        out["stage"] = "ok"
    except requests.RequestException as e:
        out["stage"] = out["stage"] or "error"; out["detail"] += " " + type(e).__name__
    return out

def main():
    s = open("webstb/channels.js", encoding="utf-8").read()
    d = json.loads(re.search(r"window.STB_DATA = (.*?);\nwindow.STB_VOD", s, re.S).group(1))
    rows = [(str(c["num"]), c["name"], c["url"], ("G" if c.get("geo") else "") + ("P" if c.get("px") else ""))
            for c in d["channels"]]
    extra = open("diag/candidates.txt", encoding="utf-8").read().split("\n")
    for line in extra:
        if "\t" in line:
            name, url = line.split("\t", 1)
            rows.append(("cand", name, url.strip(), "C"))
    with cf.ThreadPoolExecutor(max_workers=40) as ex:
        res = list(ex.map(lambda r: probe(r[2]), rows))
    # second pass for transient errors
    again = [i for i, r in enumerate(res) if r["stage"] == "error"]
    with cf.ThreadPoolExecutor(max_workers=20) as ex:
        for i, r in zip(again, ex.map(lambda i: probe(rows[i][2]), again)):
            res[i] = r
    with open("diag/probe.tsv", "w", encoding="utf-8") as f:
        f.write("num\tflags\tname\tstage\tstatus\tcors\tdetail\turl\n")
        for (num, name, url, fl), r in zip(rows, res):
            f.write(f"{num}\t{fl}\t{name}\t{r['stage']}\t{r['status']}\t{r['cors']}\t{r['detail'].strip()}\t{url}\n")
    from collections import Counter
    print(Counter((r["stage"]) for r in res))

if __name__ == "__main__":
    sys.exit(main())
