package com.klf.weavers;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.content.FileProvider;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Phone-only helpers: print the 80mm yarn slip (Android print service) and share the order form PDF. */
@CapacitorPlugin(name = "KlfNative")
public class KlfNative extends Plugin {
    private WebView printView; // kept so the page is not garbage-collected while printing

    @PluginMethod
    public void printHtml(PluginCall call) {
        String html = call.getString("html", "");
        String job = call.getString("job", "Yarn slip");
        getActivity().runOnUiThread(() -> {
            printView = new WebView(getActivity());
            printView.setWebViewClient(new WebViewClient() {
                boolean done;
                @Override
                public void onPageFinished(WebView v, String url) {
                    if (done) return;
                    done = true;
                    PrintManager pm = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                    pm.print(job, v.createPrintDocumentAdapter(job), new PrintAttributes.Builder().build());
                    call.resolve();
                }
            });
            printView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        });
    }

    @PluginMethod
    public void sharePdf(PluginCall call) {
        String url = call.getString("url", ""), token = call.getString("token", ""), name = call.getString("name", "order.pdf");
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setRequestProperty("X-Auth-Token", token);
                c.setConnectTimeout(15000);
                c.setReadTimeout(60000);
                if (c.getResponseCode() != 200) throw new Exception("server said " + c.getResponseCode() + " (is the order approved?)");
                File f = new File(getContext().getCacheDir(), name);
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                Uri u = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
                Intent i = new Intent(Intent.ACTION_SEND).setType("application/pdf")
                        .putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(Intent.createChooser(i, name));
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        }).start();
    }
}
