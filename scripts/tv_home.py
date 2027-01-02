"""Make one self-contained launch document for Android TV and GitHub Pages."""
import base64
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "webstb"
NAME = "tv-home-v1.html"


def build():
    html = (ROOT / "index.html").read_text(encoding="utf8")
    # No PWA discovery or remote fonts in the native TV document.
    html = re.sub(r'^<link [^>]*(?:fonts\.googleapis|fonts\.gstatic|apple-touch-icon|manifest)[^>]*>\n?', '', html, flags=re.M)

    def inline(match):
        name = match[1]
        source = (ROOT / name).read_text(encoding="utf8")
        if name.endswith(".css"):
            image = base64.b64encode((ROOT / "horizon.svg").read_bytes()).decode("ascii")
            source = source.replace("url('horizon.svg')", "url(data:image/svg+xml;base64," + image + ")")
            return "<style>\n" + source + "\n</style>"
        if name == "channels.js" and not re.search(r'"channels"\s*:\s*\[\s*\{', source):
            raise ValueError("Missing TV channel list")
        if re.search(r"</script|<!--", source, re.I):
            raise ValueError("Unsafe inline script delimiter in " + name)
        return "<script>\n" + source + "\n</script>"

    html = re.sub(r'<link rel="stylesheet" href="([\w.-]+\.css)(?:\?[^"]*)?">', inline, html)
    html = re.sub(r'<script src="([\w.-]+\.js)(?:\?[^"]*)?"></script>', inline, html)
    if re.search(r'<script\s+src=|<link [^>]*rel="stylesheet"', html):
        raise ValueError("Unbundled TV startup dependency")
    # Only public metadata. Watchmode data has its own expiry and stays online.
    data = [json.loads((ROOT / path).read_text(encoding="utf8"))
            for path in ("catalogue.json", "partners/partners.json")]
    payload = json.dumps(data, separators=(",", ":")).replace("<", r"\u003c")
    html = html.replace("</head>", '<script type="application/json" id="tvLibrary">' + payload + '</script>\n</head>', 1)
    document = html.rstrip() + "\n<!-- aura-tv-v1 complete -->\n"
    if len(document.encode("utf8")) > 2 * 1024 * 1024:
        raise ValueError("TV document exceeds the on-device limit")
    return document


if __name__ == "__main__":
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / NAME
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(build().encode("utf8"))
