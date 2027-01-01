/**
 * Aura CORS/HLS proxy — Cloudflare Worker.
 *
 * Makes free IPTV streams that don't send CORS headers playable in a browser by
 * re-serving them with `Access-Control-Allow-Origin: *`. For HLS it rewrites the
 * manifest so the variant playlists and media segments are fetched through the
 * proxy too (otherwise the browser would hit the origin CDN directly and be
 * blocked again).
 *
 * Usage from the page:  <worker-url>/?url=<url-encoded stream URL>
 *
 * Deploy: see proxy/README.md  (npx wrangler deploy, free tier).
 */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,HEAD,POST,OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers": "*",
};

// ---- Jio TV (viewer signs in with their OWN Jio number; we never store it) ----
const JIO_API = "https://jiotvapi.media.jio.com";
const JIO_UA = "plaYtv/7.1.8 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7";
const JIO_APPKEY = "NzNiMDhlYzQyNjJm";
function jjson(o, status) {
  return new Response(JSON.stringify(o), {
    status: status || 200,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
// Headers for an authenticated Jio playback/catalog request, from the creds the
// app holds after sign-in (it sends them per request; the Worker keeps nothing).
function jioAuthHeaders(c) {
  return {
    "Content-type": "application/x-www-form-urlencoded",
    appkey: JIO_APPKEY,
    os: "android",
    osVersion: "13",
    devicetype: "phone",
    deviceId: c.deviceId || "",
    crmid: c.crm || "",
    userId: c.crm || "",
    uniqueId: c.uniqueId || "",
    usergroup: "tvYR7NSNn7rymo3F",
    versionCode: "422",
    lbcookie: "1",
    accessToken: c.accessToken || "",
    ssotoken: c.ssoToken || "",
    "User-Agent": JIO_UA,
  };
}

// ---- Airtel Xstream (the viewer signs in with their OWN Airtel number) ----
// Requests are signed: x-atv-utkn = "<uid>:<base64(HMAC-SHA1(token, METHOD+path+?query+body))>".
const ATV_API = "https://api.airtel.tv";
const ATV_EPG = "https://epg.airtel.tv";
const ATV_PLAY = "https://play.airtel.tv";
const ATV_UA = "okhttp/4.12.0";
const ATV_APPID = "MOBILITY";
const ATV_DEVKEY = "APADdd8231gg";
const ATV_FUID = "v72UE-WQrmdaed_gi53xZLV5pa02";     // fallback creds for pre-login calls
const ATV_FTOKEN = "FKmr3XQti5C8WyRi4tRNgzgVeMk=";
const ATV_OTPMSG = "<#> Use {OTP} as your login OTP. OTP is confidential";
async function hmacSha1B64(keyStr, msgStr) {
  const te = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", te.encode(keyStr), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, te.encode(msgStr));
  let s = ""; const b = new Uint8Array(sig); for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}
async function atvUtkn(uid, token, method, path, query, body) {
  const msg = method.toUpperCase() + path + (query ? "?" + query : "") + (body || "");
  return (uid || ATV_FUID) + ":" + await hmacSha1B64(uid ? token : ATV_FTOKEN, msg);
}
function atvDid(udid) { return (udid || "openstream") + ":Phone:Android:34:13164:1.124.6:openstream:Airtel Xstream"; }
// Airtel stores the number as +91XXXXXXXXXX; accept any form and normalize.
function atvMsisdn(raw) { let d = String(raw || "").replace(/\D/g, ""); if (d.length > 10) d = d.slice(-10); return d.length === 10 ? "+91" + d : ""; }
function atvTraceId() {
  // Reference format: 8-4-4-4-12 hex + "-" + epoch millis (freshness-checked).
  var u = (crypto.randomUUID ? crypto.randomUUID() : "00000000-0000-4000-8000-000000000000");
  return u + "-" + Date.now();
}
function atvHeaders(utkn, did, extra) {
  return Object.assign({
    "Content-Type": "application/json", "x-atv-utkn": utkn, "x-atv-did": did,
    "x-atv-traceid": atvTraceId(), "User-Agent": ATV_UA,
  }, extra || {});
}
// Build the exact query string (appId first, then the given ordered pairs), URL-encoded.
function atvQuery(pairs) {
  const all = [["appId", ATV_APPID]].concat(pairs || []);
  return all.map(function (p) { return encodeURIComponent(p[0]) + "=" + encodeURIComponent(p[1]); }).join("&");
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/125.0 Safari/537.36";

const M3U8_RE = /\.m3u8(\?|$)/i;

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }

    const here = new URL(request.url);

    // Device diagnostics sink: the app POSTs a small JSON report here; we forward
    // it to the repo as a repository_dispatch so a workflow can commit it under
    // logs/. No-op (silent) unless GH_LOG_TOKEN is configured on the Worker.
    if (here.pathname === "/log") {
      if (request.method !== "POST")
        return new Response("POST only", { status: 405, headers: CORS });
      const token = env && env.GH_LOG_TOKEN;
      let body = "";
      try { body = await request.text(); } catch {}
      if (!token) return new Response("", { status: 204, headers: CORS }); // not configured
      let payload;
      try { payload = JSON.parse(body); } catch { payload = { raw: String(body).slice(0, 4000) }; }
      try {
        const gh = await fetch("https://api.github.com/repos/gnaidu05/Iptv/dispatches", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
            "User-Agent": "aura-proxy",
          },
          body: JSON.stringify({ event_type: "aura-log", client_payload: payload }),
        });
        return new Response("", { status: gh.ok ? 204 : 502, headers: CORS });
      } catch (e) {
        return new Response("", { status: 502, headers: CORS });
      }
    }

    // Shirdi Sai Baba Temple live darshan. The sai.org.in page mints
    // a short-lived signed master-playlist URL on each load; we scrape the fresh
    // token and return the master with child URLs made absolute (the variant
    // playlists and segments are open + CORS, so the player fetches them direct).
    if (here.pathname === "/sai") {
      try {
        const page = await fetch("https://sai.org.in/en/sai-video-popup", {
          headers: { "User-Agent": UA }, cf: { cacheTtl: 0 },
        });
        const html = await page.text();
        const m = html.match(/"newurl":"([^"]+)"/);
        if (!m) return new Response("sai url not found", { status: 502, headers: CORS });
        // The URL is a JSON string literal: it arrives with \/ for slashes and
        // & for the & between query params. JSON.parse unescapes all of
        // those at once (a plain \/-only replace would leave & in the
        // token query string and the CDN rejects it with a 400).
        let master;
        try { master = JSON.parse('"' + m[1] + '"'); }
        catch { master = m[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/"); }
        const resp = await fetch(master, { headers: { "User-Agent": UA }, cf: { cacheTtl: 0 } });
        if (!resp.ok) return new Response("sai upstream " + resp.status, { status: 502, headers: CORS });
        const base = new URL(master);
        const out = (await resp.text())
          .split(/\r?\n/)
          .map((line) => {
            const t = line.trim();
            if (!t || t.startsWith("#")) return line;
            try { return new URL(t, base).toString(); } catch { return line; }
          })
          .join("\n");
        return new Response(out, {
          status: 200,
          headers: { ...CORS, "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "no-store" },
        });
      } catch (e) {
        return new Response("sai fetch failed", { status: 502, headers: CORS });
      }
    }

    // ---- Jio TV sign-in + playback (the viewer's own Jio subscription) ----
    // Send a one-time passcode to the viewer's Jio mobile number.
    if (here.pathname === "/jio/otp" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const number = String(b.number || "").trim();
      if (!/^\+91\d{10}$/.test(number)) return jjson({ ok: false, error: "bad number" }, 400);
      try {
        const r = await fetch(JIO_API + "/userservice/apis/v1/loginotp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json", appname: "RJIL_JioTV", os: "android", devicetype: "phone", "User-Agent": JIO_UA },
          body: JSON.stringify({ number: btoa(number) }),
        });
        return jjson({ ok: r.status === 204 || r.ok, status: r.status });
      } catch (e) { return jjson({ ok: false, error: "send failed" }, 502); }
    }
    // Verify the passcode → returns the sign-in tokens the app then holds.
    if (here.pathname === "/jio/verify" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const number = String(b.number || "").trim();
      const otp = String(b.otp || "").trim();
      const deviceId = String(b.deviceId || "").trim();
      try {
        const payload = {
          number: btoa(number), otp,
          deviceInfo: { consumptionDeviceName: "SM-G930F", info: { type: "android", platform: { name: "SM-G930F" }, androidId: deviceId } },
        };
        const r = await fetch(JIO_API + "/userservice/apis/v1/loginotp/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json", appname: "RJIL_JioTV", os: "android", devicetype: "phone", "User-Agent": JIO_UA },
          body: JSON.stringify(payload),
        });
        const d = await r.json().catch(() => ({}));
        const accessToken = d.authToken || "";
        if (!accessToken) return jjson({ ok: false, error: d.message || "Invalid code" }, 401);
        const u = (d.sessionAttributes && d.sessionAttributes.user) || {};
        return jjson({
          ok: true, accessToken, refreshToken: d.refreshToken || "",
          ssoToken: d.ssoToken || "", crm: u.subscriberId || "", uniqueId: u.unique || "",
        });
      } catch (e) { return jjson({ ok: false, error: "verify failed" }, 502); }
    }
    // The viewer's channel list (public catalog; CORS-wrapped for the browser).
    if (here.pathname === "/jio/channels") {
      try {
        const r = await fetch(
          "https://jiotvapi.cdn.jio.com/apis/v3.1/getMobileChannelList/get/?langId=6&os=android&devicetype=phone&usertype=JIO&version=315",
          { headers: { "User-Agent": JIO_UA }, cf: { cacheTtl: 300 } });
        const body = await r.text();
        return new Response(body, { status: r.status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "max-age=300" } });
      } catch (e) { return jjson({ ok: false, error: "channels failed" }, 502); }
    }
    // Resolve a channel to a playable URL using the viewer's sign-in tokens.
    // Returns { type:"hls", url } for a normal channel, or { type:"drm", ... }
    // for a DRM (Widevine) channel (played by the app's DASH path).
    if (here.pathname === "/jio/play" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const channelId = String(b.channelId || "").trim();
      if (!channelId || !b.accessToken) return jjson({ ok: false, error: "not signed in" }, 401);
      try {
        const form = "channel_id=" + encodeURIComponent(channelId) + "&stream_type=Seek";
        const h = jioAuthHeaders(b);
        h["channel_id"] = channelId;
        const r = await fetch(JIO_API + "/playback/apis/v1.1/geturl?langId=6", { method: "POST", headers: h, body: form });
        const d = await r.json().catch(() => ({}));
        const mm = d.mpd || {};
        const hls = (d.bitrates && d.bitrates.auto) || d.result || "";
        let mpd = mm.result || (mm.bitrates && mm.bitrates.auto) || mm.auto || "";
        let key = mm.key || d.keyUrl || "";
        // The CDN auth token (hdnea=...) is embedded in whichever stream URL has
        // it; copy it onto the mpd + licence URLs if they lack it (as the app does).
        const grab = (u) => { const i = (u || "").indexOf("hdnea="); if (i < 0) return ""; let t = u.slice(i + 6); const a = t.indexOf("&"); return a < 0 ? t : t.slice(0, a); };
        const hdnea = grab(hls) || grab(d.result) || grab(mpd) || d.hdnea || "";
        const withTok = (u) => { if (!u || !hdnea || u.indexOf("hdnea=") >= 0) return u; return u + (u.indexOf("?") >= 0 ? "&" : "?") + "hdnea=" + hdnea; };
        mpd = withTok(mpd); key = withTok(key);
        // Diagnostic: report what geturl returned and what the stream CDN serves
        // when the proxy fetches it (status + first bytes), to pinpoint failures.
        if (here.searchParams.get("diag")) {
          const probe = mpd || withTok(hls) || "";
          const diag = { geturlCode: d.code, geturlMsg: d.message, type: mpd ? "drm" : (hls ? "hls" : "none"), hasHdnea: !!hdnea, keyHost: "" };
          try { diag.streamHost = probe ? new URL(probe).host : ""; } catch {}
          try { diag.keyHost = key ? new URL(key).host : ""; } catch {}
          if (probe) {
            try {
              const pr = await fetch(probe, { headers: { "User-Agent": JIO_UA, Accept: "*/*" }, redirect: "follow" });
              diag.streamStatus = pr.status;
              diag.streamCt = pr.headers.get("Content-Type") || "";
              diag.streamEnc = pr.headers.get("Content-Encoding") || "";
              const t = await pr.text();
              diag.streamLen = t.length;
              diag.snippet = t.slice(0, 180);
            } catch (e) { diag.streamErr = String(e && e.message || e); }
          }
          return jjson({ ok: true, diag });
        }
        if (mpd) return jjson({ ok: true, type: "drm", mpd, key, hdnea });
        if (hls) return jjson({ ok: true, type: "hls", url: withTok(hls), hdnea });
        return jjson({ ok: false, error: d.message || "no stream (channel not in your plan?)", code: d.code || r.status }, 403);
      } catch (e) { return jjson({ ok: false, error: "play failed" }, 502); }
    }
    // HLS proxy for Jio streams: rewrites the manifest's child URLs back through
    // here and sends the Jio player User-Agent, so the browser can play them.
    if (here.pathname === "/jio/m") {
      const ju = here.searchParams.get("u");
      if (!ju) return new Response("need u", { status: 400, headers: CORS });
      let uu;
      try { uu = new URL(ju); if (!/^https?:$/.test(uu.protocol)) throw 0; }
      catch { return new Response("bad u", { status: 400, headers: CORS }); }
      const fwd = { "User-Agent": JIO_UA, Accept: "*/*" };
      const range = request.headers.get("Range"); if (range) fwd["Range"] = range;
      let resp;
      try { resp = await fetch(uu.toString(), { headers: fwd, redirect: "follow", cf: { cacheTtl: 0 } }); }
      catch (e) { return new Response("jio upstream failed", { status: 502, headers: CORS }); }
      const ct = resp.headers.get("Content-Type") || "";
      const isM = M3U8_RE.test(uu.pathname) || /mpegurl/i.test(ct);
      if (isM) {
        const text = await resp.text();
        const self = here.origin + "/jio/m?u=";
        const out = text.split(/\r?\n/).map((line) => {
          const t = line.trim();
          if (t === "") return line;
          if (t.startsWith("#")) {
            return line.replace(/URI="([^"]+)"/g, (m, uri) => {
              try { return 'URI="' + self + encodeURIComponent(new URL(uri, uu).toString()) + '"'; } catch { return m; }
            });
          }
          try { return self + encodeURIComponent(new URL(t, uu).toString()); } catch { return line; }
        }).join("\n");
        return new Response(out, { status: 200, headers: { ...CORS, "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "no-store" } });
      }
      // DASH manifest (DRM channels): inject an absolute <BaseURL> pointing at the
      // real CDN directory, so the player resolves segment URLs to the CDN; the
      // player's own request filter then routes each back through this proxy.
      const isMpd = /\.mpd(\?|$)/i.test(uu.pathname) || /dash\+xml/i.test(ct);
      if (isMpd) {
        let text = await resp.text();
        const dir = uu.toString().replace(/[^/]*(\?.*)?$/, "");
        if (!/<BaseURL>/i.test(text)) {
          text = text.replace(/(<MPD\b[^>]*>)/i, '$1<BaseURL>' + dir + '</BaseURL>');
        }
        return new Response(text, { status: 200, headers: { ...CORS, "Content-Type": "application/dash+xml", "Cache-Control": "no-store" } });
      }
      const headers = new Headers(CORS);
      for (const k of ["Content-Type", "Content-Length", "Accept-Ranges", "Content-Range"]) {
        const v = resp.headers.get(k); if (v) headers.set(k, v);
      }
      headers.set("Cache-Control", "no-store");
      return new Response(resp.body, { status: resp.status, headers });
    }
    // Widevine licence proxy for Jio DRM channels. The browser's EME sends a
    // binary challenge here; we forward it to Jio's licence server with the
    // viewer's sign-in headers and return the binary licence.
    if (here.pathname === "/jio/license" && request.method === "POST") {
      const key = here.searchParams.get("key");
      if (!key) return new Response("need key", { status: 400, headers: CORS });
      let ku; try { ku = new URL(key); if (!/^https?:$/.test(ku.protocol)) throw 0; } catch { return new Response("bad key", { status: 400, headers: CORS }); }
      const c = {
        accessToken: here.searchParams.get("at") || "",
        ssoToken: here.searchParams.get("sso") || "",
        crm: here.searchParams.get("crm") || "",
        uniqueId: here.searchParams.get("uid") || "",
        deviceId: here.searchParams.get("did") || "",
      };
      const channelId = here.searchParams.get("cid") || "";
      const body = await request.arrayBuffer();
      const lh = {
        accesstoken: c.accessToken, ssotoken: c.ssoToken,
        appName: "RJIL_JioTV", "x-platform": "android", os: "android", osVersion: "13",
        subscriberId: c.crm, crmid: c.crm, userId: c.crm, uniqueId: c.uniqueId,
        deviceId: c.deviceId, devicetype: "phone", versionCode: "422",
        usergroup: "tvYR7NSNn7rymo3F", channelid: channelId,
        srno: "18000101", "User-Agent": JIO_UA, "Content-Type": "application/octet-stream",
      };
      try {
        const lr = await fetch(ku.toString(), { method: "POST", headers: lh, body });
        const buf = await lr.arrayBuffer();
        return new Response(buf, { status: lr.status, headers: { ...CORS, "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
      } catch (e) { return new Response("license failed", { status: 502, headers: CORS }); }
    }

    // ---- Airtel Xstream: sign-in + playback (the viewer's own Airtel plan) ----
    // Step 1: POST /v8/user/login with requireOtp:true — signed with the app's
    // anonymous credential, this sends the OTP AND mints a fresh device session
    // (uid/token) which step 2 uses to sign the verify. (The old generateOtp
    // endpoint is dead — it returns "Illegal Argument".)
    function atvLoginBody(extra) {
      return JSON.stringify(Object.assign({ deviceType: "Airtel Xstream", deviceKey: ATV_DEVKEY }, extra));
    }
    async function atvLogin(uid, token, did, body) {
      const path = "/v8/user/login";
      const query = atvQuery([]);
      const utkn = await atvUtkn(uid, token, "POST", path, query, body);
      const r = await fetch(ATV_API + path + "?" + query, {
        method: "POST",
        headers: atvHeaders(utkn, did, { "x-atv-imsi": "", "x-atv-network-type": "1", "x-atv-last-purge": "0" }),
        body,
      });
      const d = await r.json().catch(() => ({}));
      return { status: r.status, d };
    }
    if (here.pathname === "/airtel/otp" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const msisdn = atvMsisdn(b.number);
      if (!msisdn) return jjson({ ok: false, error: "bad number" }, 400);
      try {
        const body = atvLoginBody({ requireOtp: "true", msisdn, wifi: "1" });
        const { status, d } = await atvLogin("", "", atvDid(b.did), body);   // anonymous
        // Airtel returns a device uid/token here even before OTP entry.
        if (d.token && d.uid) {
          return jjson({ ok: true, duid: d.uid, dtoken: d.token, detected: !!d.msisdnDetected, sent: msisdn });
        }
        return jjson({ ok: false, error: d.errortitle || d.message || "couldn’t send the code", sent: msisdn, code: d.errorcode || status });
      } catch (e) { return jjson({ ok: false, error: "send failed" }, 502); }
    }
    // Step 2: POST /v8/user/login with requireOtp:false + the OTP — signed with
    // the device session (duid/dtoken) from step 1 — returns the authenticated
    // account (uid/token/authToken + circle/language).
    if (here.pathname === "/airtel/verify" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const msisdn = atvMsisdn(b.number);
      const otp = String(b.otp || "").trim();
      try {
        const body = atvLoginBody({ requireOtp: "false", msisdn, otp, wifi: "1" });
        const { status, d } = await atvLogin(b.duid || "", b.dtoken || "", atvDid(b.did), body);
        if ((status >= 200 && status < 300) && d.success && d.token) {
          const props = d.properties || (d.userConfig && d.userConfig.userProperties) || {};
          const lang = String(props.ln || props.lg || "hi").split(",")[0];
          return jjson({
            ok: true, uid: d.uid || "", token: d.token || "",
            authToken: d.authToken || d.auth_token || "",
            circle: props.cl || "", lang: lang, cp: props.cp || "",
          });
        }
        return jjson({ ok: false, error: d.errortitle || d.message || "Invalid code", code: d.errorcode || status }, 401);
      } catch (e) { return jjson({ ok: false, error: "verify failed" }, 502); }
    }
    // The viewer's Airtel channel list.
    if (here.pathname === "/airtel/channels" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      if (!b.uid || !b.token) return jjson({ ok: false, error: "not signed in" }, 401);
      try {
        const path = "/app/v3/content/channels";
        const pairs = [];
        if (b.circle) pairs.push(["cl", b.circle]);
        pairs.push(["ln", b.lang || "hi"]);
        const query = atvQuery(pairs);
        const utkn = await atvUtkn(b.uid, b.token, "GET", path, query, "");
        const r = await fetch(ATV_EPG + path + "?" + query, { headers: atvHeaders(utkn, atvDid(b.did)) });
        const body = await r.text();
        return new Response(body, { status: r.status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "max-age=300" } });
      } catch (e) { return jjson({ ok: false, error: "channels failed" }, 502); }
    }
    // Resolve an Airtel channel to a playable URL (HLS) or flag it DRM.
    if (here.pathname === "/airtel/play" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const contentId = String(b.contentId || "").trim();
      if (!contentId || !b.uid) return jjson({ ok: false, error: "not signed in" }, 401);
      try {
        const path = "/v4/user/content/playback";
        const lang = b.lang || "hi";
        const query = atvQuery([["contentId", contentId], ["psl", ""], ["usl", lang]]);
        const extra = {};
        if (b.cp) extra["x-atv-cp"] = b.cp;
        if (b.authToken) extra["x-atv-stkn"] = b.authToken;
        const utkn = await atvUtkn(b.uid, b.token, "GET", path, query, "");
        const r = await fetch(ATV_PLAY + path + "?" + query, { headers: atvHeaders(utkn, atvDid(b.did), extra) });
        const d = await r.json().catch(() => ({}));
        const pb = d.playback || {};
        let url = pb.playUrl || (pb.shift && pb.shift.url) || "";
        const drm = d.drm && d.drm.licenceUrl ? d.drm : null;
        if (!url) return jjson({ ok: false, error: (d.errortitle || d.message || "no stream (not in your plan?)") }, 403);
        if (drm) {
          // Airtel issues DRM licences only to its own STB client, so these
          // channels can't be played here — report it clearly.
          return jjson({ ok: true, type: "drm", url, headers: pb.headers || {}, drmHost: (function () { try { return new URL(drm.licenceUrl).host; } catch { return ""; } })() });
        }
        return jjson({ ok: true, type: /\.mpd(\?|$)/i.test(url.split("?")[0]) ? "dash" : "hls", url, headers: pb.headers || {} });
      } catch (e) { return jjson({ ok: false, error: "play failed" }, 502); }
    }

    const target = here.searchParams.get("url");
    if (!target) {
      return new Response("Aura proxy. Use /?url=<encoded stream url>", {
        status: 400,
        headers: { ...CORS, "Content-Type": "text/plain" },
      });
    }

    let upstreamUrl;
    try {
      upstreamUrl = new URL(target);
      if (!/^https?:$/.test(upstreamUrl.protocol)) throw new Error("scheme");
    } catch {
      return new Response("Bad url", { status: 400, headers: CORS });
    }

    const fwd = { "User-Agent": UA, Accept: "*/*" };
    const range = request.headers.get("Range");
    if (range) fwd["Range"] = range;
    // A referer/origin matching the stream host helps some CDNs.
    fwd["Referer"] = upstreamUrl.origin + "/";

    let resp;
    try {
      resp = await fetch(upstreamUrl.toString(), {
        headers: fwd,
        redirect: "follow",
        cf: { cacheTtl: 0 },
      });
    } catch (e) {
      return new Response("Upstream fetch failed: " + e, {
        status: 502,
        headers: CORS,
      });
    }

    const ct = resp.headers.get("Content-Type") || "";
    const isManifest =
      M3U8_RE.test(upstreamUrl.pathname) ||
      /mpegurl/i.test(ct) ||
      ct.includes("application/x-mpegURL");

    // Base used to rewrite child URLs back through this proxy.
    const self = here.origin;

    if (isManifest) {
      const text = await resp.text();
      // Only rewrite a genuine playlist. If the upstream failed (e.g. a geo
      // 403 returned as an HTML error page), pass the real status through so
      // the player sees the failure instead of a rewritten error page.
      const ok = resp.status >= 200 && resp.status < 300 && text.trimStart().startsWith("#EXTM3U");
      if (!ok) {
        return new Response(text, {
          status: resp.status && resp.status >= 400 ? resp.status : 502,
          headers: { ...CORS, "Content-Type": "text/plain", "Cache-Control": "no-store" },
        });
      }
      const out = rewriteManifest(text, upstreamUrl, self);
      return new Response(out, {
        status: 200,
        headers: {
          ...CORS,
          "Content-Type": "application/vnd.apple.mpegurl",
          "Cache-Control": "no-store",
        },
      });
    }

    // Segments / keys / anything else: stream straight through with CORS added.
    const headers = new Headers(CORS);
    for (const h of ["Content-Type", "Content-Length", "Accept-Ranges", "Content-Range"]) {
      const v = resp.headers.get(h);
      if (v) headers.set(h, v);
    }
    headers.set("Cache-Control", "no-store");
    return new Response(resp.body, { status: resp.status, headers });
  },
};

function proxied(absUrl, self) {
  return self + "/?url=" + encodeURIComponent(absUrl);
}

function rewriteManifest(text, baseUrl, self) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let line of lines) {
    const t = line.trim();
    if (t === "") {
      out.push(line);
      continue;
    }
    if (t.startsWith("#")) {
      // Rewrite URI="..." attributes (EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA, …).
      line = line.replace(/URI="([^"]+)"/g, (m, uri) => {
        try {
          return 'URI="' + proxied(new URL(uri, baseUrl).toString(), self) + '"';
        } catch {
          return m;
        }
      });
      out.push(line);
      continue;
    }
    // A plain URI line: a variant playlist or a media segment.
    try {
      out.push(proxied(new URL(t, baseUrl).toString(), self));
    } catch {
      out.push(line);
    }
  }
  return out.join("\n");
}
