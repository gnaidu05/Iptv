package tv.aura.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.net.Uri;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** Official title links only. All sign-in and playback stay in the external app. */
public final class PartnerActivity extends MainActivity {
    private static final String ORIGIN = "https://gnaidu05.github.io";
    private WebView connected;
    private final Map<String, String> links = new HashMap<>();

    // The content is attached before the first page navigation.
    @Override public void onContentChanged() {
        super.onContentChanged();
        ViewGroup root = findViewById(android.R.id.content);
        if (root == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebView page = findPage(root);
        if (page == null || page == connected) return;
        if (links.isEmpty() && !loadTitles()) return;
        WebViewCompat.addWebMessageListener(page, "AuraPartners", Collections.singleton(ORIGIN),
            (view, message, origin, mainFrame, reply) -> {
                if (!mainFrame || !"https".equals(origin.getScheme()) || !"gnaidu05.github.io".equals(origin.getAuthority())) return;
                String current = view.getUrl();
                if (current == null) return;
                Uri top = Uri.parse(current);
                if (!"https".equals(top.getScheme()) || !"gnaidu05.github.io".equals(top.getAuthority())) return;
                String path = top.getEncodedPath();
                if (!"/Iptv/webstb/".equals(path) && !"/Iptv/webstb/index.html".equals(path)) return;
                if (message.getType() != androidx.webkit.WebMessageCompat.TYPE_STRING) return;
                String url = message.getData();
                if (links.containsKey(url)) launchOfficial(url, links.get(url));
                else Toast.makeText(this, "Update Aura to open this title.", Toast.LENGTH_SHORT).show();
            });
        connected = page;
    }

    private WebView findPage(View view) {
        if (view instanceof WebView) return (WebView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView child = findPage(group.getChildAt(i));
                if (child != null) return child;
            }
        }
        return null;
    }

    // Match the exact URLs bundled at build time, independent of remote content.
    private boolean loadTitles() {
        try (BufferedReader input = new BufferedReader(new InputStreamReader(
                getAssets().open("partners.json"), "UTF-8"))) {
            StringBuilder json = new StringBuilder();
            String line;
            while ((line = input.readLine()) != null) json.append(line);
            JSONArray groups = new JSONArray(json.toString());
            for (int i = 0; i < groups.length(); i++) {
                JSONObject service = groups.getJSONObject(i);
                String home = service.getString("url");
                String app = packageFor(Uri.parse(home).getHost());
                if (app == null || !home.startsWith("https://")) continue;
                links.put(home, app);
                JSONArray titles = service.getJSONArray("titles");
                for (int j = 0; j < titles.length(); j++) {
                    String link = titles.getJSONObject(j).getString("url");
                    if (link.startsWith("https://") &&
                            Uri.parse(home).getAuthority().equals(Uri.parse(link).getAuthority())) {
                        links.put(link, app);
                    }
                }
            }
            return !links.isEmpty();
        } catch (IOException | JSONException e) {
            links.clear();
            return false;
        }
    }

    private String packageFor(String host) {
        boolean tv = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_TYPE_MASK)
                == Configuration.UI_MODE_TYPE_TELEVISION;
        if ("www.netflix.com".equals(host)) return tv ? "com.netflix.ninja" : "com.netflix.mediaclient";
        if ("www.primevideo.com".equals(host)) return tv ? "com.amazon.amazonvideo.livingroom" : "com.amazon.avod.thirdpartyclient";
        if ("www.hotstar.com".equals(host)) return "in.startv.hotstar";
        if ("www.sunnxt.com".equals(host)) return "com.suntv.sunnxt";
        if ("www.aha.video".equals(host)) return "ahaflix.tv";
        return null;
    }

    private boolean openExternal(Intent intent) {
        try {
            startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            return false;
        }
    }

    private void launchOfficial(String url, String app) {
        Intent title = new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE);
        if (openExternal(new Intent(title).setPackage(app)) || openExternal(title)) return;
        // TVs without a browser may only support launching the partner's home screen.
        Intent home = new Intent(Intent.ACTION_MAIN).setPackage(app);
        if (openExternal(new Intent(home).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)) ||
                openExternal(home.addCategory(Intent.CATEGORY_LAUNCHER))) {
            Toast.makeText(this, "Find the title in the provider app.", Toast.LENGTH_SHORT).show();
        } else {
            Toast.makeText(this, "Install the provider app or a browser to open this link.", Toast.LENGTH_LONG).show();
        }
    }
}
