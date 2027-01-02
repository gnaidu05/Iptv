"""Build the short-lived Watchmode supplement in Pages staging only, never in Git."""
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.request import Request, HTTPRedirectHandler, build_opener
from urllib.error import HTTPError
from urllib.parse import urlsplit, parse_qs

SITE = Path(__file__).resolve().parents[1] / "webstb"
PUBLISHED = "https://gnaidu05.github.io/Iptv/webstb/watchmode.json"
ID = re.compile(r"tt[0-9]{7,10}")
VIDEO = re.compile(r"[a-zA-Z0-9_-]{11}")
DAY = 86400

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def fetch(url, key=None):
    headers = {"Accept":"application/json"}
    if key:
        headers["X-API-Key"] = key
    req = Request(url, headers=headers)
    with build_opener(NoRedirect()).open(req, timeout=9) as res:
        return json.loads(res.read(500000))

def clip(url):
    if not isinstance(url,str):
        return None
    u = urlsplit(url)
    if u.hostname in ("www.youtube.com","youtube.com","m.youtube.com") and u.path == "/watch":
        value = parse_qs(u.query).get("v",[""])[0]
    elif u.hostname == "youtu.be":
        value = u.path.lstrip("/")
    else:
        return None
    return value if VIDEO.fullmatch(value) else None

def extract(data, ident, now):
    if data.get("imdb_id") != ident:
        return {}
    entry = {"at":now}
    score = data.get("user_rating")
    if type(score) in (int,float) and 0 < score <= 10:
        entry["rating"] = round(score,1)
    video = clip(data.get("trailer"))
    if video:
        entry["trailer"] = video
    names = []
    for person in data.get("cast") or []:
        name = person.get("full_name")
        if person.get("type") == "Cast" and isinstance(name,str) and 0<len(name)<70:
            names.append(name)
    if names:
        entry["cast"] = names[:5]
    return entry

def main():
    now = int(time.time())
    key = os.environ.get("WATCHMODE_API_KEY","").strip()
    out = SITE/"watchmode.json"
    out.unlink(missing_ok=True)
    catalogue = json.loads((SITE/"catalogue.json").read_text())
    wanted = {m["id"]:m for m in catalogue["titles"]+catalogue["movies"]
              if ID.fullmatch(str(m.get("id",""))) and not all(m.get(k) for k in ("rating","cast","trailer"))}
    try:
        prior = fetch(PUBLISHED)
        cache = {k:v for k,v in prior.items() if k in wanted and 0 <= now-v["at"] < DAY*28}
    except Exception:
        cache = {}
    calls = 0
    if key and "--refresh" in sys.argv:
        # Eight requests per scheduled run, including IMDb ID resolution and cast.
        for ident in sorted(wanted, key=lambda i:cache.get(i,{}).get("at",0)):
            if calls>=8:
                break
            if ident in cache and now-cache[ident]["at"] < 18*DAY:
                continue
            if calls:
                time.sleep(1)
            calls+=1
            try:
                url = "https://api.watchmode.com/v1/title/" + ident + "/details/"
                if not wanted[ident].get("cast"):
                    url += "?append_to_response=cast-crew"
                payload=fetch(url,key)
                record=extract(payload,ident,now)
                if record:
                    cache[ident]=record
            except HTTPError as e:
                print("::warning::Watchmode returned HTTP", e.code)
                if e.code==404:
                    cache[ident]={"at":now}
                else:
                    break
            except Exception:
                print("::warning::Watchmode unavailable. Using available credits and ratings.")
                break
    elif "--refresh" in sys.argv:
        print("Watchmode inactive. Set WATCHMODE_API_KEY in GitHub Actions secrets.")
    body = json.dumps(cache,ensure_ascii=False,separators=(',',':'))
    if key and key in body:
        raise ValueError('Unexpected Watchmode response')
    out.write_text(body)
    print("Watchmode requests:",calls,"• Records:",sum(len(m)>1 for m in cache.values()))
    for field in ("rating", "trailer", "cast"):
        added = [wanted[i]["name"] for i, item in cache.items()
                 if item.get(field) and not wanted[i].get(field)]
        print("Watchmode added",field,len(added),"•",", ".join(added[:3]))

if __name__=='__main__':
    main()
