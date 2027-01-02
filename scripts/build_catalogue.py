"""Refresh public film listings and credits. No login, playback URLs or API keys."""
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from http.client import HTTPException
import json
from pathlib import Path
import re
import sys
import unicodedata
from urllib.parse import urljoin, urlsplit, quote

from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "webstb/catalogue.json"
BASE = 'https://www.airtelxstream.in'
LANGS = ['Tamil', 'Hindi', 'Marathi', 'Telugu', 'Malayalam', 'Kannada', 'Bengali']
FILM = re.compile(r'https://www[.]airtelxstream[.]in/movies/([a-z0-9-]+)/[a-zA-Z0-9_-]+')
ID = re.compile(r'tt[0-9]{7,10}')
SEEDS = json.loads((ROOT / 'scripts/movie_seeds.json').read_text())
OFFLINE = '--offline' in sys.argv

def get(url, *, html=False):
    if OFFLINE:
        return None
    try:
        with urlopen(url,timeout=10) as response:
            if urlsplit(response.url).hostname != urlsplit(url).hostname:
                return None
            body = response.read(5000000).decode('utf-8', 'replace')
            return body if html else json.loads(body)
    except (OSError, ValueError, HTTPException):
        return None

def normal(value):
    return ''.join(ch for ch in unicodedata.normalize('NFKD', value.lower()) if ch.isalnum())

def image(url):
    if isinstance(url, str) and re.fullmatch(r'https://(?:images[.]metahub[.]space|m[.]media-amazon[.]com|image[.]tmdb[.]org|(?:img|image)[.]airtel[.]tv|(?:xstreamcp-assets-msp|ultra-assets|nammaflix-assets)[.]streamready[.]in)/[^\s"<>]+', url):
        return url

class Listing(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links, self.page, self.text = {}, {}, []
        self.current = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'a':
            url = urljoin(BASE, attrs.get('href') or '').split('?')[0]
            self.current = url if FILM.fullmatch(url) else None
            if self.current:
                self.links.setdefault(url, attrs.get('title') or '')
        if tag == 'img' and self.current and attrs.get('alt'):
            self.links[self.current] = attrs['alt']
        if tag == 'meta':
            self.page[attrs.get('property') or attrs.get('name')] = attrs.get('content') or ''

    def handle_data(self, text):
        if 0 < len(text) < 4000:
            self.text.append(text)
        if self.current and not self.links[self.current] and text.strip():
            self.links[self.current] = text.strip()

    def handle_endtag(self, tag):
        if tag == 'a':
            self.current = None

def listing(language):
    doc = Listing()
    doc.feed(get(f'{BASE}/movies/{language.lower()}-movies', html=True) or '')
    out = []
    for url, label in doc.links.items():
        label = re.sub(r'\s+', ' ', label).strip()
        label = re.sub(r'\s+(?:Movie|U/A|Add To Watchlist)\b.*', '', label, flags=re.I)
        slug = FILM.fullmatch(url)[1]
        if not label or normal(label) != normal(slug):
            label = slug.replace('-', ' ').title()
        if not 1 <= len(label) <= 90:
            continue
        out.append(dict(name=label, lang=language, provider='Airtel Xstream Play',
                        type='Movie', url=url))
    print(language, len(out), 'public links')
    return out

def details(entry):
    # Never transfer an old film's credits to a remake with a similar title.
    entry = dict(entry)
    year = None
    if entry.get('url') and (not entry.get('id') or not entry.get('cast') or not entry.get('art')):
        doc = Listing()
        doc.feed(get(entry['url'], html=True) or '')
        title = doc.page.get('og:title','')
        year = re.search(r'\b(19\d\d|20\d\d)\b', title[len(entry['name']):])
        art = doc.page.get('og:image','')
        if art.startswith('//'):
            art='https:'+art
        if image(art):
            entry['art'] = art
        elif art:
            print("Unrecognised poster host:", urlsplit(art).hostname)
        # Public film page lists the billed actors, including dubbed titles.
        text = re.sub(r'\s+', ' ', ''.join(doc.text))
        credits = re.search(r'(?:remarkable cast, including |[Tt]he film features )(.{3,350}?)(?:, [^,]{1,90} showcases|,? delivering |,? who deliver )', text)
        if credits and not entry.get('cast'):
            names = re.split(r',\s*| and ', credits[1])
            entry['cast'] = [name.strip() for name in names if re.fullmatch(r"[\w .’'-]{2,50}",name)][:5]
    if entry.get('cast'):
        entry['cast'] = [name for name in entry['cast'] if name.lower() not in ('others','and others')]
    if not entry.get('id'):
        if not year:
            return entry
        entry['year'] = int(year[0])
        data = get('https://v3-cinemeta.strem.io/catalog/movie/top/search=' + quote(entry['name'], safe='') + '.json') or {}
        hits = [m for m in data.get('metas', []) if normal(m.get('name','')) == normal(entry['name'])
                and str(m.get('releaseInfo',''))[:4] == year[0] and ID.fullmatch(m.get('id',''))]
        if len(hits) != 1:
            return entry
        entry['id'] = hits[0]['id']
    ident = entry['id']
    if not ID.fullmatch(ident):
        return entry
    kind = 'series' if entry.get('type') == 'Series' or entry['name'] in ('Scam 1992','Ayali','Taj') else 'movie'
    data = get(f'https://v3-cinemeta.strem.io/meta/{kind}/{ident}.json') or {}
    meta = data.get('meta') or {}
    if meta.get('id') != ident:
        meta = {}
    if not meta.get('imdbRating') or not meta.get('cast'):
        extra = get(f'https://cinemeta-live.strem.io/meta/{kind}/{ident}.json') or {}
        extra = extra.get('meta') or {}
        if extra.get('id') == ident:
            for field in ('imdbRating','poster','cast','trailers'):
                if not meta.get(field) and extra.get(field):
                    meta[field] = extra[field]
    rating = meta.get('imdbRating')
    cast = meta.get('cast') or []
    poster = image(meta.get('poster'))
    if not rating or not poster or not cast:
        title = get('https://api.imdbapi.dev/titles/' + ident) or {}
        if title.get('id') == ident:
            rating = rating or (title.get('rating') or {}).get('aggregateRating')
            cast = cast or [p.get('displayName') for p in title.get('stars',[])]
            poster = image((title.get('primaryImage') or {}).get('url')) or poster
    if poster:
        entry['poster'] = poster.replace('metahub.space/poster/small/', 'metahub.space/poster/medium/')
    entry.setdefault('poster', f'https://images.metahub.space/poster/medium/{ident}/img')
    if isinstance(cast,list) and not entry.get('cast'):
        entry['cast'] = [s for s in cast if isinstance(s,str) and 0 < len(s) < 80][:5]
    if re.fullmatch(r'[0-9](?:[.][0-9]+)?|10(?:[.]0+)?', str(rating)) and 0 < float(rating) <= 10:
        entry['rating'] = round(float(rating),1)
    if not entry.get('trailer'):
        for clip in meta.get('trailers') or []:
            if isinstance(clip,dict) and str(clip.get('type','')).lower()=='trailer' and re.fullmatch(r'[a-zA-Z0-9_-]{11}',str(clip.get('source',''))):
                entry['trailer'] = clip['source']
                break
    return entry

def update(item):
    try:
        return details(item)
    except (ValueError, TypeError, KeyError, AttributeError, IndexError):
        return item

def main():
    old = json.loads(OUT.read_text()) if OUT.exists() else {}
    records = {m['id']:m for m in old.get('titles', [])}
    seeds = [{**records.get(s['id'],{}), **s} for s in SEEDS]
    # Keep partner URLs separate. Only enrich curated titles by exact IMDb ID.
    groups = json.loads((ROOT / 'webstb/partners/partners.json').read_text())
    known = {m['id'] for m in seeds}
    for group in groups:
        for title in group['titles']:
            ident = title['id']
            if ident not in known and ID.fullmatch(ident):
                seed = {k:title[k] for k in ('name','year','id','cast','type')}
                seeds.append({**records.get(ident,{}), **seed})
                known.add(ident)
    prior = {m['url']:m for m in old.get('movies', [])}
    curated = (ROOT / 'webstb/ott.js').read_text()
    seen = set(re.findall(r'url:"([^"]+)"', curated))
    links = dict(re.findall(r'[{]name:"([^"]+)",[^}]*?url:"(https://www[.]airtelxstream[.]in/(?:movies|tv-shows)/[a-z0-9-]+/[a-zA-Z0-9_-]+)"', curated))
    for seed in seeds:
        if seed['name'] in links:
            seed['url'] = links[seed['name']]
    entries = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        for language, found in zip(LANGS, pool.map(listing, LANGS)):
            cached = [m for m in prior.values() if m['lang']==language]
            chosen = []
            for item in found + cached:
                url = item['url']
                if url in seen or not FILM.fullmatch(url):
                    continue
                seen.add(url)
                chosen.append({**prior.get(url,{}), **item})
                if len(chosen) >= 6:
                    break
            entries.extend(chosen)
        titles = list(pool.map(update, seeds))
        movies = list(pool.map(update, entries))
    for seed in titles:
        seed.pop('url', None)
    # When a source has no poster, prefer a title that has one before it.
    movies.sort(key=lambda entry: -sum(bool(entry.get(k)) for k in ('poster','art','cast','rating','trailer')))
    print('Posters:', sum(bool(x.get('poster') or x.get('art')) for x in titles+movies),
          '• Cast:', sum(bool(x.get('cast')) for x in titles+movies))
    output = dict(titles=titles, movies=movies)
    if old.get('movies') and len(movies)<len(old['movies'])*0.7:
        raise RuntimeError('Empty refresh, keeping previous listings')
    if output != old:
        OUT.write_text(json.dumps(output, ensure_ascii=False, indent=2) + '\n')
    print('New releases:', len(movies), '• Ratings:', sum(bool(x.get('rating')) for x in titles+movies),
          '• Trailer links:', sum(bool(x.get('trailer')) for x in titles+movies))
    if not OFFLINE and not movies:
        print('::warning::No new partner listings were available.')

if __name__ == '__main__':
    main()
