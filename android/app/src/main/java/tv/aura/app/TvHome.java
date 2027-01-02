package tv.aura.app;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicBoolean;

/** Serve a complete TV Home immediately, keeping the normal HTTPS storage origin.
 * Updates are staged after boot and never replace a running document. */
final class TvHome {
    private static final String NAME = "tv-home-v1.html";
    private static final String ORIGIN = "gnaidu05.github.io";
    private static final String PATH = "/Iptv/webstb/";
    private static final int LIMIT = 2 * 1024 * 1024;
    private static final AtomicBoolean fetching = new AtomicBoolean();
    private final Context context;
    private final File saved;
    private volatile boolean bundledOnly;
    volatile String source = "Online";

    TvHome(Context context, String version, boolean recovering) {
        this.context = context.getApplicationContext();
        saved = new File(context.getCacheDir(), version + "-" + NAME);
        bundledOnly = recovering;
    }

    WebResourceResponse intercept(WebResourceRequest request) {
        if (!request.isForMainFrame() || !"GET".equals(request.getMethod())) return null;
        Uri uri = request.getUrl();
        if (!"https".equals(uri.getScheme()) || !ORIGIN.equals(uri.getEncodedAuthority())
                || !(PATH.equals(uri.getEncodedPath()) || (PATH + "index.html").equals(uri.getEncodedPath()))) return null;

        InputStream stream = null;
        if (!bundledOnly && complete(saved)) {
            try {
                stream = new FileInputStream(saved);
                source = "Saved update";
            } catch (IOException ignored) { /* Cache evicted between validation and open. */ }
        }
        if (stream == null) {
            try {
                stream = context.getAssets().open(NAME);
                source = "Installed";
            } catch (IOException missing) {
                source = "Online";
                return null;
            }
        }
        return new WebResourceResponse("text/html", "UTF-8", 200, "OK",
                Collections.singletonMap("Cache-Control", "no-store"), stream);
    }

    boolean useInstalled() {
        if (bundledOnly || !"Saved update".equals(source)) return false;
        bundledOnly = true;
        saved.delete();
        return true;
    }

    static boolean complete(File file) {
        byte[] end = "<!-- aura-tv-v1 complete -->\n".getBytes(StandardCharsets.UTF_8);
        if (file.length() <= end.length || file.length() > LIMIT) return false;
        try (RandomAccessFile stream = new RandomAccessFile(file, "r")) {
            if (!"<!doctype html>".equals(stream.readLine())) return false;
            stream.seek(stream.length() - end.length);
            byte[] tail = new byte[end.length];
            stream.readFully(tail);
            return Arrays.equals(end, tail);
        } catch (IOException ignored) { return false; }
    }

    void refreshLater() {
        if (bundledOnly || !fetching.compareAndSet(false, true)) return;
        new Thread(() -> {
            try {
                update();
            } catch (IOException | RuntimeException ignored) {
                // Offline or incomplete download. The previous copy remains usable.
            } finally {
                fetching.set(false);
            }
        }, "AuraHomeRefresh").start();
    }

    private void update() throws IOException {
        long age = System.currentTimeMillis() - saved.lastModified();
        boolean cached = complete(saved);
        if (cached && age >= 0 && age < 15 * 60000L) return;
        File temp = new File(saved.getPath() + ".part");
        HttpURLConnection connection = (HttpURLConnection)
                new URL("https://" + ORIGIN + PATH + NAME).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(10000);
            connection.setUseCaches(false);
            if (cached) {
                String tag = context.getSharedPreferences("tv-home", 0).getString(saved.getName(), "");
                if (!tag.isEmpty()) connection.setRequestProperty("If-None-Match", tag);
            }
            int code = connection.getResponseCode();
            if (code == 304 && cached) {
                saved.setLastModified(System.currentTimeMillis());
                return;
            }
            String type = connection.getContentType();
            if (code != 200 || type == null || !type.startsWith("text/html")) return;
            try (InputStream input = connection.getInputStream();
                 FileOutputStream output = new FileOutputStream(temp)) {
                byte[] buffer = new byte[16384];
                int count, total = 0;
                while ((count = input.read(buffer)) != -1) {
                    total += count;
                    if (total > LIMIT) return;
                    output.write(buffer, 0, count);
                }
            }
            if (complete(temp) && temp.renameTo(saved)) {
                context.getSharedPreferences("tv-home", 0).edit()
                        .putString(saved.getName(), connection.getHeaderField("ETag")).apply();
            }
        } finally {
            temp.delete();
            connection.disconnect();
        }
    }
}
