package tv.aura.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.webkit.PermissionRequest;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.widget.Toast;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.TextView;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * Aura — a thin WebView shell around the hosted web app
 * (https://gnaidu05.github.io/Iptv/webstb/). It keeps the live channel list and
 * weekly refreshes working, enables HLS playback, and supports HTML5 fullscreen
 * video so the in-app fullscreen button behaves like a native player.
 *
 * It loads the page with ?app=1 (so the web app surfaces the channels a plain
 * browser can't play) and intercepts cross-origin requests to add CORS headers,
 * so those non-CORS streams play natively — no proxy needed.
 */
public class MainActivity extends Activity {

    private static final String APP_URL = "https://gnaidu05.github.io/Iptv/webstb/?app=1&ott=1&player=24&xstream=1";
    private static final String HOST = "gnaidu05.github.io";

    private long createdAt = 0;
    private TvHome tvHome;
    private long homeReadyMs;
    private int navigation;

    // First paint may be just the background. Check for working controls without
    // waiting for window.onload, which also waits for external artwork.
    private void checkHome(int id) {
        if (id != navigation || web == null || tvHome == null || homeReadyMs > 0) return;
        WebView page = web;
        page.evaluateJavascript("window.auraHomeReady===true && !!document.querySelector('#tvbar button')", result -> {
            if (page != web || id != navigation || homeReadyMs > 0) return;
            if ("true".equals(result)) {
                homeReadyMs = Math.max(1, since());
                if (!pageFinished) markLoaded(page);
                else { summarySent = false; publishSummary(); }
                ui.postDelayed(tvHome::refreshLater, 5000);
            } else if (since() < 15000L) {
                ui.postDelayed(() -> checkHome(id), 350);
            }
        });
    }


    private void showStatus(String msg) {
        if (status == null) return;
        // Clean, user-facing text only — no version/timing/progress numbers
        // (those go to local logs, not the screen).
        status.setText(msg);
        status.setVisibility(View.VISIBLE);
    }

    private void hideStatus() {
        if (status != null) status.setVisibility(View.GONE);
    }

    private String loadSummary() {
        return "prog " + maxProgress + "% · starts " + startedCount + " · reloads " + reloadTries
                + "\nt0=" + tStarted + " tP=" + tFirstProgress + " tC=" + tCommit + " tF=" + tFinished + " ms";
    }

    /** The page is on screen: clear the loading overlay and stop the watchdog. */
    private void markLoaded(WebView view) {
        if (view != web || pageFinished) return;
        pageFinished = true; reloadTries = 0;
        summarySent = false;
        publishSummary();
        ui.removeCallbacks(watchdog);
        // Page is up — just clear the overlay (no on-screen timing/debug text).
        hideStatus();
        // Force the WebView to recomposite its surface — some TV panels show a
        // black WebView until something triggers a redraw.
        if (view != null) {
            final WebView w = view;
            w.postInvalidate();
            w.setVisibility(View.GONE);
            ui.post(new Runnable() { @Override public void run() { if (web == w) w.setVisibility(View.VISIBLE); } });
        }
        Log.i("AuraDiag", "Loaded in " + since() + " ms, " + loadSummary());
    }

    private String appVersionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) { return "?"; }
    }

    /** Main-frame load failed or hung: show a message and reload with backoff,
     *  which recovers the common cold-launch case where Wi-Fi isn't up yet. */
    private void retryLoad(String msg) {
        ui.removeCallbacks(watchdog);
        if (web == null) return;
        if (reloadTries < 6) {
            reloadTries++;
            showStatus(msg);
            long delay = Math.min(8000L, 1000L * reloadTries);
            ui.postDelayed(new Runnable() {
                @Override public void run() {
                    if (!pageFinished && web != null) { hadError = false; web.loadUrl(appUrl()); }
                }
            }, delay);
        } else {
            showStatus("Can't reach Aura.\nCheck this TV's internet connection, then reopen the app.");
        }
    }

    /** URL to load — adds &tv=1 on a TV so the web app switches to its 10-foot,
     *  fully D-pad-navigable layout instead of the phone/browser layout. Uses
     *  normal HTTP caching (no per-launch cache-buster): re-downloading the page
     *  and channel list every launch made cold start very slow on TV boxes; the
     *  app updates on revalidation instead. */
    private String appUrl() {
        String url = isTelevision() ? APP_URL + "&tv=1" : APP_URL;
        long age = System.currentTimeMillis() - getPreferences(MODE_PRIVATE).getLong("lastRendererExit", 0);
        return age >= 0 && age < 300000L ? url + "&lite=1" : url;
    }

    /** True on Android TV / Fire TV / Google TV (leanback / TV ui-mode). */
    private boolean isTelevision() {
        try {
            android.app.UiModeManager um =
                    (android.app.UiModeManager) getSystemService(UI_MODE_SERVICE);
            if (um != null && um.getCurrentModeType()
                    == android.content.res.Configuration.UI_MODE_TYPE_TELEVISION) {
                return true;
            }
        } catch (Exception ignored) { }
        return getPackageManager().hasSystemFeature("android.software.leanback");
    }
    private static final String UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/125.0 Safari/537.36";
    // Jio streams must be fetched with the Jio player User-Agent, on this device's
    // own (residential/Jio) IP — Jio's stream CDN returns 451 to datacenter proxies
    // but serves on-network requests fine. The __hdnea__ cookie the manifest sets
    // must then be replayed on every segment request.
    private static final String JIO_UA =
            "plaYtv/7.1.8 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7";
    private volatile String jioHdnea = null;   // last __hdnea__ cookie from a Jio manifest

    /** Jio stream/segment CDNs that fence to on-network IPs and need the Jio UA. */
    private static boolean isJioStream(String host) {
        if (host == null) return false;
        host = host.toLowerCase();
        return host.endsWith(".cdn.jio.com") || host.endsWith(".jio.com")
                || host.contains("jiotvbpk") || host.contains("jiotv");
    }

    private WebView web;
    private FullscreenChromeClient chrome;

    protected void releasePage() { }

    private void disposePage() {
        cancelProbe();
        ui.removeCallbacksAndMessages(null);
        WebView old = web;
        web = null;
        releasePage();
        if (customView != null) root.removeView(customView);
        customView = null;
        customViewCallback = null;
        if (old != null) {
            root.removeView(old);
            old.destroy();
        }
    }

    // A dead renderer cannot be used again. Allow one automatic restart per minute.
    private void rendererLost(boolean crashed) {
        long now = System.currentTimeMillis();
        long elapsed = now - getPreferences(MODE_PRIVATE).getLong("lastRendererExit", 0);
        getPreferences(MODE_PRIVATE).edit().putLong("lastRendererExit", now).apply();
        recordProblem(crashed ? "Renderer crashed" : "System stopped renderer");
        Log.w("AuraDiag", crashed ? "Renderer crashed" : "System stopped renderer");
        finishMediaRequest(mediaRequest, false, true);
        disposePage();
        if (isFinishing() || isDestroyed()) return;
        if (elapsed < 0 || elapsed >= 60000L) {
            showStatus("Restarting Aura in light mode…");
            ui.post(() -> { if (!isFinishing() && !isDestroyed()) recreate(); });
        } else {
            showStatus("Aura paused after repeated interruptions.\nPress OK or tap to restart. Back exits.");
            status.setFocusable(true);
            status.setFocusableInTouchMode(true);
            status.setOnClickListener(v -> { v.setEnabled(false); recreate(); });
            status.requestFocus();
        }
    }
    private FrameLayout root;

    // Load resilience: on a cold TV launch the network is often not up yet, so
    // the first page fetch fails and the WebView shows a black screen. We show a
    // native loading/error overlay and auto-retry the main-frame load.
    private final Handler ui = new Handler(Looper.getMainLooper());
    private TextView status;
    private int reloadTries = 0;
    private boolean pageFinished = false;
    private boolean hadError = false;
    // Load timeline instrumentation (all offsets in ms from createdAt).
    private int startedCount = 0, maxProgress = 0;
    private long tStarted = 0, tFirstProgress = 0, tCommit = 0, tFinished = 0;
    private String paintVia = "none";
    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            // Only reload if the page truly never started loading — reloading a
            // slow-but-progressing load just restarts it and makes things worse.
            if (!pageFinished && maxProgress < 10) retryLoad("Still connecting…");
        }
    };
    private long since() { return createdAt > 0 ? android.os.SystemClock.elapsedRealtime() - createdAt : -1; }

    // HTML5 fullscreen video state
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        createdAt = android.os.SystemClock.elapsedRealtime();
        tv = isTelevision();
        if (tv) tvHome = new TvHome(this, appVersionName(), appUrl().contains("&lite=1"));
        if (tv && android.os.Build.VERSION.SDK_INT >= 30) {
            new Thread(this::readPreviousExit, "AuraExitHistory").start();
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#05070e"));
        root.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        web = new WebView(this);
        web.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.setBackgroundColor(Color.parseColor("#05070e"));

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                if (view == web) rendererLost(detail.didCrash());
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                return handleNavigation(request.getUrl().toString());
            }

            private boolean handleNavigation(String url) {
                // Keep only Aura pages inside the WebView that exposes AuraShell.
                Uri uri = Uri.parse(url);
                if ("https".equals(uri.getScheme()) && "gnaidu05.github.io".equals(uri.getAuthority())
                        && ("/Iptv/webstb/".equals(uri.getPath()) || "/Iptv/webstb/index.html".equals(uri.getPath()))) {
                    return false;
                }
                if ("https://www.jiotv.com/".equals(url)) {
                    // Open the installed provider app, or its official site. No account data is forwarded.
                    try {
                        Intent jio = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                                .setPackage("com.jio.jioplay.tv").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(jio);
                    } catch (ActivityNotFoundException | SecurityException unavailable) {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
                        } catch (ActivityNotFoundException | SecurityException noBrowser) {
                            Toast.makeText(MainActivity.this, "Open JioTV on your phone to find this channel.",
                                    Toast.LENGTH_LONG).show();
                        }
                    }
                    return true;
                }
                // Only public catalogue links leave Aura. Never load a partner
                // sign-in page inside the WebView that exposes AuraShell.
                if (url.matches("https://www[.]airtelxstream[.]in/(movies|tv-shows|player)/[a-z0-9-]+/[a-zA-Z0-9_-]+")) {
                    launchPartner(uri, isTelevision() ? "tv.airtel.xstream.tvapp" : "tv.accedo.airtel.wynk");
                } else if (url.matches("https://www[.]zee5[.]com/(movies|web-series)/details/[a-z0-9-]+/[a-z0-9-]+")) {
                    launchPartner(uri, "com.graymatrix.did");
                } else if (url.matches("https://www[.]sonyliv[.]com/(movies|shows)/[a-z0-9-]+")) {
                    launchPartner(uri, "com.sonyliv");
                }
                return true;
            }

            private boolean tryOpen(Intent intent) {
                try {
                    startActivity(intent);
                    return true;
                } catch (ActivityNotFoundException | SecurityException missing) {
                    return false;
                }
            }

            private void launchPartner(Uri uri, String appId) {
                Intent page = new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE);
                if (tryOpen(new Intent(page).setPackage(appId))) return;
                if (tryOpen(page)) return;
                // TV boxes often have no browser and only a launcher intent.
                Intent home = new Intent(Intent.ACTION_MAIN).setPackage(appId)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                boolean opened = isTelevision() && tryOpen(new Intent(home).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER));
                if (!opened) opened = tryOpen(home.addCategory(Intent.CATEGORY_LAUNCHER));
                Toast.makeText(MainActivity.this, opened
                        ? "Search for this title in the partner app."
                        : "Install the partner app or a browser to open this title.",
                        Toast.LENGTH_LONG).show();
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                if (tvHome != null && req.isForMainFrame()) {
                    WebResourceResponse home = tvHome.intercept(req);
                    if (home != null) return home;
                }
                return proxyIfNeeded(req);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (view != web) return;
                pageFinished = false; hadError = false;
                startedCount++;
                if (tvHome != null) {
                    final int id = ++navigation;
                    homeReadyMs = 0;
                    ui.postDelayed(() -> checkHome(id), 250);
                    ui.postDelayed(() -> {
                        if (id == navigation && web == view && homeReadyMs == 0 && tvHome.useInstalled()) {
                            showStatus("Opening the installed Home…");
                            web.loadUrl(appUrl());
                        }
                    }, 8500);
                }
                if (tStarted == 0) tStarted = since();
                showStatus("Loading Aura…");
                ui.removeCallbacks(watchdog);
                ui.postDelayed(watchdog, 25000);   // only reloads if progress stays <10%
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                // First real paint — the app is on screen. This is the success
                // signal, NOT onPageFinished (whose load event waits for every
                // sub-resource and can lag minutes on a TV).
                if (tCommit == 0) tCommit = since();
                if ("none".equals(paintVia)) paintVia = "commit";
                markLoaded(view);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (tFinished == 0) tFinished = since();
                if (!hadError) { if ("none".equals(paintVia)) paintVia = "finished"; markLoaded(view); }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, android.webkit.WebResourceError err) {
                if (!pageFinished && req != null && req.isForMainFrame()) { hadError = true; retryLoad("Couldn't connect — retrying…"); }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse resp) {
                if (!pageFinished && req != null && req.isForMainFrame()) { hadError = true; retryLoad("Couldn't connect — retrying…"); }
            }

            // Pre-API-23 devices (Android 5.0/5.1) get the deprecated callback;
            // only the main document URL triggers a retry.
            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int errorCode, String desc, String failingUrl) {
                if (!pageFinished && failingUrl != null && failingUrl.contains("/Iptv/webstb")) {
                    hadError = true; retryLoad("Couldn't connect — retrying…");
                }
            }
        });

        chrome = new FullscreenChromeClient();
        web.setWebChromeClient(chrome);

        // Diagnostics bridge: the web app reports device/timing info and errors
        // here; we mirror them to logcat (adb logcat -s AuraDiag AuraWeb) and to a
        // local log file, so sluggishness/black-screen reports can be investigated.
        web.addJavascriptInterface(new DiagBridge(), "AuraShell");

        // Android TV: the WebView must hold focus so the remote's D-pad reaches
        // the page as arrow-key events (the web app handles arrow/Enter/Back nav).
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);

        root.addView(web);

        // Native loading/error overlay over the dark background (so a slow or
        // failed load is never just a black screen). The version is shown large
        // so the running build is verifiable on screen.
        status = new TextView(this);
        status.setText("Loading…");
        status.setTextColor(Color.parseColor("#e7ecf5"));
        status.setTextSize(26);
        status.setGravity(Gravity.CENTER);
        status.setPadding(60, 40, 60, 40);
        FrameLayout.LayoutParams slp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.gravity = Gravity.CENTER;
        root.addView(status, slp);

        setContentView(root);
        web.requestFocus();

        // TV Home is versioned separately. Keep cached artwork across upgrades.
        if (!tv) clearCacheOnUpdate();

        // Always open the original HTTPS URL for consistent account storage.
        // TV serves the launch document locally. The phone app uses the live site.
        web.loadUrl(appUrl());

        // Keep startup diagnostics local.
        ui.postDelayed(new Runnable() {
            @Override public void run() { if (!pageFinished) showStatus("Still loading…"); }
        }, 9000);

        // Stall recovery: if the page still hasn't painted after 35s, reload it
        // once (even if it was slowly progressing) so it can't hang forever. Capped
        // so it never becomes the old tight reload loop.
        ui.postDelayed(new Runnable() {
            @Override public void run() {
                if (!pageFinished && web != null && reloadTries < 2) {
                    reloadTries++; hadError = false;
                    showStatus("Taking a while — retrying once…");
                    web.loadUrl(appUrl());
                }
            }
        }, 35000);
    }

    private void clearCacheOnUpdate() {
        try {
            android.content.SharedPreferences sp = getSharedPreferences("aura", MODE_PRIVATE);
            int last = sp.getInt("lastVer", -1);
            int cur = getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
            if (last != cur) {
                web.clearCache(true);
                sp.edit().putInt("lastVer", cur).apply();
                appendLog("AuraDiag", "cleared WebView cache on update " + last + "->" + cur);
            }
        } catch (Exception ignored) { }
    }

    /**
     * Re-fetch cross-origin requests natively and return them with CORS headers,
     * so streams whose servers omit Access-Control-Allow-Origin still play. The
     * app's own assets (same host) are left to the WebView. Returns null on any
     * problem, falling back to default handling.
     */
    private WebResourceResponse proxyIfNeeded(WebResourceRequest req) {
        try {
            android.net.Uri u = req.getUrl();
            String host = u.getHost();
            String scheme = u.getScheme();
            if (host == null || host.equalsIgnoreCase(HOST)) return null;   // app assets
            if (scheme == null || !(scheme.equals("http") || scheme.equals("https"))) return null;
            if (isPassthrough(host)) return null;   // let the WebView handle YouTube/Google natively
            if (isImage(u.getPath())) return null;  // logos/images aren't CORS-gated; fetch natively (faster, parallel)

            String method = req.getMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                return new WebResourceResponse(
                        "text/plain", "utf-8", 204, "No Content", corsHeaders(),
                        new java.io.ByteArrayInputStream(new byte[0]));
            }
            if (!"GET".equalsIgnoreCase(method)) return null;

            boolean jio = isJioStream(host);

            HttpURLConnection c = (HttpURLConnection) new URL(u.toString()).openConnection();
            c.setInstanceFollowRedirects(true);
            c.setConnectTimeout(12000);
            c.setReadTimeout(20000);
            c.setRequestMethod("GET");
            c.setRequestProperty("User-Agent", jio ? JIO_UA : UA);
            c.setRequestProperty("Accept", "*/*");
            Map<String, String> rh = req.getRequestHeaders();
            if (jio) {
                // Jio: no Referer/Origin, identity encoding, and replay the
                // __hdnea__ cookie the manifest handed us on every segment.
                c.setRequestProperty("Accept-Encoding", "identity");
                if (jioHdnea != null) c.setRequestProperty("Cookie", jioHdnea);
                // forward any auth headers the web app attached (tokens, etc.)
                if (rh != null) for (Map.Entry<String, String> e : rh.entrySet()) {
                    String k = e.getKey();
                    if (k == null) continue;
                    String kl = k.toLowerCase();
                    if (kl.equals("host") || kl.equals("origin") || kl.equals("referer")
                            || kl.equals("user-agent") || kl.equals("accept-encoding")
                            || kl.equals("cookie") || kl.equals("connection")) continue;
                    c.setRequestProperty(k, e.getValue());
                }
            } else {
                c.setRequestProperty("Referer", scheme + "://" + host + "/");
            }
            if (rh != null && rh.get("Range") != null) c.setRequestProperty("Range", rh.get("Range"));
            c.connect();

            int code = c.getResponseCode();
            String reason = c.getResponseMessage();
            if (reason == null || reason.isEmpty()) reason = "OK";

            // Capture a fresh __hdnea__ cookie from a Jio manifest/segment response
            // so later segment requests authenticate.
            if (jio) {
                try {
                    java.util.Map<String, java.util.List<String>> hf = c.getHeaderFields();
                    if (hf != null) for (Map.Entry<String, java.util.List<String>> e : hf.entrySet()) {
                        if (e.getKey() == null || !e.getKey().equalsIgnoreCase("Set-Cookie")) continue;
                        for (String sc : e.getValue()) {
                            if (sc != null && sc.contains("__hdnea__=")) {
                                int i = sc.indexOf("__hdnea__=");
                                int j = sc.indexOf(';', i);
                                jioHdnea = (j > 0 ? sc.substring(i, j) : sc.substring(i)).trim();
                            }
                        }
                    }
                } catch (Exception ignored) { }
            }

            String ctype = c.getContentType();
            String mime = "application/octet-stream";
            String enc = null;
            if (ctype != null) {
                int sc = ctype.indexOf(';');
                mime = (sc > 0 ? ctype.substring(0, sc) : ctype).trim();
                int ci = ctype.toLowerCase().indexOf("charset=");
                if (ci >= 0) enc = ctype.substring(ci + 8).trim();
            }

            Map<String, String> headers = corsHeaders();
            copyHeader(c, headers, "Accept-Ranges");
            copyHeader(c, headers, "Content-Range");
            copyHeader(c, headers, "Content-Length");
            headers.put("Cache-Control", "no-store");

            InputStream body = (code >= 400) ? c.getErrorStream() : c.getInputStream();
            if (body == null) body = new java.io.ByteArrayInputStream(new byte[0]);
            // Buffer so the WebView reads segments in large chunks, not byte-by-byte.
            return new WebResourceResponse(mime, enc, code, reason, headers,
                    new java.io.BufferedInputStream(body, 64 * 1024));
        } catch (Exception e) {
            return null;
        }
    }

    /** Static image assets (channel logos) — not subject to CORS, so let the
     *  WebView fetch them directly instead of re-routing through our proxy. */
    private static boolean isImage(String path) {
        if (path == null) return false;
        String p = path.toLowerCase();
        return p.endsWith(".png") || p.endsWith(".jpg") || p.endsWith(".jpeg")
                || p.endsWith(".webp") || p.endsWith(".gif") || p.endsWith(".svg")
                || p.endsWith(".ico") || p.endsWith(".bmp");
    }

    /** Hosts that must use the WebView's own networking (cookies, auth) rather
     * than our CORS re-fetch — chiefly the YouTube embed player and its CDN. */
    private static boolean isPassthrough(String host) {
        host = host.toLowerCase();
        String[] skip = {"youtube.com", "youtube-nocookie.com", "googlevideo.com",
                "ytimg.com", "ggpht.com", "google.com", "gstatic.com", "googleapis.com",
                "doubleclick.net", "googlesyndication.com"};
        for (String s : skip) {
            if (host.equals(s) || host.endsWith("." + s)) return true;
        }
        return false;
    }

    private static Map<String, String> corsHeaders() {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Access-Control-Allow-Methods", "GET,HEAD,OPTIONS");
        h.put("Access-Control-Allow-Headers", "*");
        h.put("Access-Control-Expose-Headers", "*");
        return h;
    }

    private static void copyHeader(HttpURLConnection c, Map<String, String> into, String name) {
        String v = c.getHeaderField(name);
        if (v != null) into.put(name, v);
    }

    /** Device/runtime facts the web diagnostics can't see, prepended to reports. */
    private String deviceInfo() {
        String wv = "?";
        try {
            android.content.pm.PackageInfo pi = WebView.getCurrentWebViewPackage();
            if (pi != null) wv = pi.packageName + " " + pi.versionName;
        } catch (Throwable ignored) { }
        return "device=" + android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL
                + "; androidSdk=" + android.os.Build.VERSION.SDK_INT
                + "; tv=" + isTelevision() + "; webview=" + wv;
    }

    /** Append a line to logcat and a capped local log file (adb pull, or a file
     *  manager, can retrieve it from the app's external files dir). */
    private void appendLog(String tag, String line) {
        Log.i(tag, line);
        try {
            java.io.File dir = getExternalFilesDir(null);
            if (dir == null) return;
            java.io.File f = new java.io.File(dir, "aura-log.txt");
            if (f.length() > 256 * 1024) f.delete();   // keep it small
            java.io.FileWriter w = new java.io.FileWriter(f, true);
            w.write(System.currentTimeMillis() + " [" + tag + "] " + line + "\n");
            w.close();
        } catch (Exception ignored) { }
    }

    /** Exposed to the page as window.AuraShell — the web app reports here. */
    private class DiagBridge {
        @android.webkit.JavascriptInterface
        public void diag(String json) { appendLog("AuraDiag", deviceInfo() + "; " + json); }
        @android.webkit.JavascriptInterface
        public void log(String msg) { appendLog("AuraWeb", msg); }
        @android.webkit.JavascriptInterface
        public String info() { return deviceInfo(); }

    }

    /** Ask for protected playback only on the hosted Aura page. */
    private PermissionRequest mediaRequest;
    private AlertDialog mediaDialog;
    private boolean mediaConsentThisSession;

    private boolean isAuraPage() {
        if (web == null || web.getUrl() == null || isFinishing() || isDestroyed()) return false;
        Uri page = Uri.parse(web.getUrl());
        return "https".equals(page.getScheme()) && HOST.equals(page.getAuthority())
                && ("/Iptv/webstb/".equals(page.getPath()) || "/Iptv/webstb/index.html".equals(page.getPath()));
    }

    private void finishMediaRequest(PermissionRequest request, boolean allow, boolean cancelled) {
        if (request == null || request != mediaRequest) return;
        mediaRequest = null;
        AlertDialog dialog = mediaDialog;
        mediaDialog = null;
        if (dialog != null) dialog.dismiss();
        if (cancelled) return;
        if (allow && isAuraPage()) {
            mediaConsentThisSession = true;
            request.grant(new String[] {PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID});
        } else {
            request.deny();
        }
    }

    private class FullscreenChromeClient extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            Uri origin = request.getOrigin();
            String[] resources = request.getResources();
            if (origin == null || !"https".equals(origin.getScheme()) || !HOST.equals(origin.getAuthority())
                    || !isAuraPage() || mediaRequest != null || resources.length != 1
                    || !PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(resources[0])) {
                request.deny();
                return;
            }
            mediaRequest = request;
            if (mediaConsentThisSession) {
                finishMediaRequest(request, true, false);
                return;
            }
            mediaDialog = new AlertDialog.Builder(MainActivity.this)
                    .setTitle("Allow protected playback?")
                    .setMessage("Aura on gnaidu05.github.io needs a protected media identifier to request playback licences for this session.")
                    .setPositiveButton("Allow", (dialog, which) -> finishMediaRequest(request, true, false))
                    .setNegativeButton("Decline", (dialog, which) -> finishMediaRequest(request, false, false))
                    .setOnCancelListener(dialog -> finishMediaRequest(request, false, false))
                    .show();
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            finishMediaRequest(request, false, true);
        }

        @Override
        public boolean onConsoleMessage(android.webkit.ConsoleMessage m) {
            // Console callbacks run on the UI thread. Do not open and write a file
            // for each network or image error while scrolling through the catalogue.
            if (m != null && m.messageLevel() == android.webkit.ConsoleMessage.MessageLevel.ERROR)
                Log.w("AuraWeb", "Page error at line " + m.lineNumber());
            return true;
        }

        @Override
        public void onProgressChanged(WebView view, int newProgress) {
            if (newProgress > 0 && tFirstProgress == 0) tFirstProgress = since();
            if (newProgress > maxProgress) maxProgress = newProgress;
            if (!pageFinished) showStatus("Loading…");
            // The page is actually downloading/parsing — don't let the watchdog
            // reload it (reloading a slow-but-working load only makes it slower).
            if (newProgress >= 10 && !pageFinished) ui.removeCallbacks(watchdog);
            if (newProgress >= 100) { if ("none".equals(paintVia)) paintVia = "progress"; markLoaded(view); }
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (web == null || customView != null) {
                callback.onCustomViewHidden();
                return;
            }
            customView = view;
            customViewCallback = callback;
            web.setVisibility(View.GONE);
            root.addView(customView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            enterImmersive();
        }

        @Override
        public void onHideCustomView() {
            if (customView == null || web == null) return;
            root.removeView(customView);
            customView = null;
            customViewCallback.onCustomViewHidden();
            web.setVisibility(View.VISIBLE);
            exitImmersive();
        }
    }

    private void enterImmersive() {
        View d = getWindow().getDecorView();
        d.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    private void exitImmersive() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
    }

    // A live but wedged renderer never calls onRenderProcessGone. Only one probe
    // can be outstanding. Its timeout runs on Android's UI thread, outside JS.
    private boolean foreground, tv, waitingForRestart;
    private long lastKeyTime;
    private int probeId;
    private volatile String previousExit = "";
    private boolean summarySent;

    // Only the main Aura document should see this status, never embedded frames.
    private void publishSummary() {
        if (!tv || summarySent || !isAuraPage()) return;
        android.content.SharedPreferences prefs = getPreferences(MODE_PRIVATE);
        long when = prefs.getLong("problemTime", 0);
        String last = when == 0 ? "" : "\n" + prefs.getString("problem", "") + " · " +
                java.text.DateFormat.getDateTimeInstance(3, 3).format(new java.util.Date(when));
        String summary = "Aura " + appVersionName() + " · Android " + android.os.Build.VERSION.RELEASE
                + (tvHome != null && homeReadyMs > 0 ? "\nHome ready · " + homeReadyMs + " ms · " + tvHome.source : "")
                + last + previousExit;
        summarySent = true;
        web.evaluateJavascript("window.auraStability=" + org.json.JSONObject.quote(summary) +
                ";window.dispatchEvent(new Event('aura-stability'));", null);
    }

    private void cancelProbe() {
        probeId++;
        ui.removeCallbacks(probe);
        ui.removeCallbacks(showRecovery);
        if (waitingForRestart) {
            waitingForRestart = false;
            status.setOnClickListener(null);
            status.setClickable(false);
            hideStatus();
        }
    }

    private final Runnable showRecovery = () -> {
        if (!foreground || web == null || isFinishing() || isDestroyed()) return;
        if (mediaDialog != null || !pageFinished || !hasWindowFocus()) {
            cancelProbe();
            ui.postDelayed(this.probe, 5000);
            return;
        }
        waitingForRestart = true;
        recordProblem("Interface stopped responding");
        summarySent = false;
        status.setBackgroundColor(Color.rgb(15, 15, 24));
        status.bringToFront();
        status.setOnClickListener(v -> restartFromPrompt());
        showStatus("Aura isn’t responding.\nPress OK to restart or Back to exit.");
    };

    private void restartFromPrompt() {
        if (!waitingForRestart) return;
        cancelProbe();
        getPreferences(MODE_PRIVATE).edit().putLong("lastRendererExit", System.currentTimeMillis()).apply();
        recreate();
    }

    private final Runnable probe = new Runnable() {
        @Override public void run() {
            if (!foreground || web == null || isFinishing() || isDestroyed()) return;
            if (!hasWindowFocus() || mediaDialog != null || !pageFinished) {
                ui.postDelayed(this, 5000);
                return;
            }
            final int token = ++probeId;
            ui.postDelayed(showRecovery, 12000);
            web.evaluateJavascript("1", result -> {
                if (token != probeId) return;
                cancelProbe();
                if (foreground && web != null) {
                    publishSummary();
                    ui.postDelayed(this, 5000);
                }
            });
        }
    };

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!tv) return;
        cancelProbe();
        if (focused && foreground && web != null) ui.postDelayed(probe, 5000);
    }

    private void recordProblem(String event) {
        getPreferences(MODE_PRIVATE).edit().putString("problem", event)
                .putLong("problemTime", System.currentTimeMillis()).apply();
    }

    // The OS may record an app exit even when our process couldn't write a log.
    // Keep the reason and time only. Never read traces, URLs or account data.
    @android.annotation.TargetApi(30)
    private void readPreviousExit() {
        try {
            android.app.ActivityManager manager =
                    (android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE);
            for (android.app.ApplicationExitInfo item :
                    manager.getHistoricalProcessExitReasons(getPackageName(), 0, 8)) {
                if (!getPackageName().equals(item.getProcessName())) continue;
                String label;
                switch (item.getReason()) {
                    case android.app.ApplicationExitInfo.REASON_ANR: label = "App not responding"; break;
                    case android.app.ApplicationExitInfo.REASON_LOW_MEMORY: label = "Low memory"; break;
                    case android.app.ApplicationExitInfo.REASON_CRASH: label = "App crash"; break;
                    case android.app.ApplicationExitInfo.REASON_CRASH_NATIVE: label = "Native crash"; break;
                    default: continue;
                }
                previousExit = "\nLast Android incident · " + label + " · " +
                        java.text.DateFormat.getDateTimeInstance(3, 3).format(new java.util.Date(item.getTimestamp()));
                ui.post(() -> {
                    summarySent = false;
                    if (pageFinished && foreground && !waitingForRestart) publishSummary();
                });
                return;
            }
        } catch (RuntimeException ignored) { /* Some TV vendors omit this history. */ }
    }

    /**
     * Drive the web app with the TV remote's D-pad. WebView does not reliably
     * deliver D-pad arrow/OK presses to the page's JS key handlers (which is why
     * the boot screen could get stuck and the grid wouldn't move), so we map them
     * to the arrow/Enter keys the web app listens for and inject them directly,
     * consuming the native event to avoid double navigation. Back is left to the
     * framework so onBackPressed() runs. Non-D-pad keys fall through unchanged.
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (mediaDialog != null) return super.dispatchKeyEvent(event);
        if (waitingForRestart && event.getAction() == KeyEvent.ACTION_DOWN) {
            if (event.getKeyCode() == KeyEvent.KEYCODE_BACK) { finish(); return true; }
            if (event.getKeyCode() == KeyEvent.KEYCODE_DPAD_CENTER || event.getKeyCode() == KeyEvent.KEYCODE_ENTER) {
                if (event.getRepeatCount() == 0) restartFromPrompt();
                return true;
            }
        }
        if (web != null && customView == null && event.getAction() == KeyEvent.ACTION_DOWN) {
            String key = null;
            switch (event.getKeyCode()) {
                case KeyEvent.KEYCODE_DPAD_UP:    key = "ArrowUp"; break;
                case KeyEvent.KEYCODE_DPAD_DOWN:  key = "ArrowDown"; break;
                case KeyEvent.KEYCODE_DPAD_LEFT:  key = "ArrowLeft"; break;
                case KeyEvent.KEYCODE_DPAD_RIGHT: key = "ArrowRight"; break;
                case KeyEvent.KEYCODE_DPAD_CENTER:
                case KeyEvent.KEYCODE_ENTER:
                case KeyEvent.KEYCODE_NUMPAD_ENTER: key = "Enter"; break;
                default: break;
            }
            if (key != null) {
                if (tv && event.getRepeatCount() > 0 &&
                        ("Enter".equals(key) || event.getEventTime() - lastKeyTime < 130)) return true;
                lastKeyTime = event.getEventTime();
                injectKey(key);
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    /** Dispatch a synthetic keydown to the page so its remote-nav handlers run. */
    private void injectKey(String key) {
        final String js = "(function(k){try{document.dispatchEvent("
                + "new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}))}"
                + "catch(e){}})('" + key + "');";
        web.evaluateJavascript(js, null);
    }

    @Override
    public void onBackPressed() {
        if (web == null || waitingForRestart) { finish(); return; }
        if (customView != null) {
            chrome.onHideCustomView();
            return;
        }
        // Ask the web app to close one UI layer (player, search…). It
        // returns "true" if it handled Back; otherwise we fall back to native.
        web.evaluateJavascript("(window.auraBack&&window.auraBack())?true:false", value -> {
            if (!"true".equals(value)) {
                runOnUiThread(() -> {
                    if (web == null || isFinishing() || isDestroyed()) return;
                    if (web.canGoBack()) {
                        web.goBack();
                    } else {
                        finish();
                    }
                });
            }
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        // Always load the live page. No WebView history in the activity state bundle.
    }

    @Override
    protected void onPause() {
        foreground = false;
        cancelProbe();
        super.onPause();
        if (web != null) web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        if (web != null) web.onResume();
        if (tv && web != null) {
            cancelProbe();
            ui.postDelayed(probe, 5000);
        }
    }

    @Override
    protected void onDestroy() {
        finishMediaRequest(mediaRequest, false, false);
        disposePage();
        super.onDestroy();
    }
}
