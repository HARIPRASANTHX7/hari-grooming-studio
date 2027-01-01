#!/bin/bash
set -euo pipefail
export JAVA_HOME=$HOME/workspace/android-tools/jdk17
export PATH=$JAVA_HOME/bin:$PATH
SDK=$HOME/workspace/android-tools/sdk
BT=$SDK/build-tools/36.0.0
AJAR=$SDK/platforms/android-36/android.jar
ROOT=$HOME/workspace/projects/hari-grooming-platform
PW=$(grep "Store password" $ROOT/android/KEYSTORE-INFO.txt | awk '{print $3}')
mkdir -p $HOME/workspace/goals/grooming-booking-platform/files

build_app() {
  local key=$1 pkg=$2 label=$3 url=$4 icon=$5 out=$6
  local work=$ROOT/android/webview-$key
  rm -rf $work; mkdir -p $work/src/$(echo $pkg|tr . /) $work/res/mipmap-xxxhdpi $work/res/mipmap-anydpi-v26 $work/res/drawable-xxxhdpi $work/res/values $work/classes $work/dex
  cp $icon $work/res/mipmap-xxxhdpi/ic_launcher.png
  cp $icon $work/res/drawable-xxxhdpi/ic_launcher_foreground.png
  cat > $work/res/values/colors.xml <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#000000</color>
</resources>
XML
  cat > $work/res/mipmap-anydpi-v26/ic_launcher.xml <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@drawable/ic_launcher_foreground"/>
</adaptive-icon>
XML
  cp $work/res/mipmap-anydpi-v26/ic_launcher.xml $work/res/mipmap-anydpi-v26/ic_launcher_round.xml
  cat > $work/AndroidManifest.xml <<EOF
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="$pkg">
    <uses-permission android:name="android.permission.INTERNET"/>
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>
    <application android:label="$label" android:icon="@mipmap/ic_launcher" android:roundIcon="@mipmap/ic_launcher_round"
        android:theme="@android:style/Theme.Black.NoActionBar"
        android:usesCleartextTraffic="false" android:allowBackup="true">
        <activity android:name=".MainActivity" android:exported="true"
            android:configChanges="orientation|screenSize|keyboardHidden"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN"/>
                <category android:name="android.intent.category.LAUNCHER"/>
            </intent-filter>
        </activity>
    </application>
</manifest>
EOF
  local srcdir=$work/src/$(echo $pkg|tr . /)
  cat > $srcdir/MainActivity.java <<EOF
package $pkg;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.*;
import android.widget.ProgressBar;
import android.widget.FrameLayout;
public class MainActivity extends Activity {
    private WebView web; private ProgressBar bar;
    private static final String HOME = "$url";
    @Override protected void onCreate(Bundle s) {
        super.onCreate(s);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        root.addView(web, new FrameLayout.LayoutParams(-1,-1));
        root.addView(bar, new FrameLayout.LayoutParams(-1, 8));
        setContentView(root);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setSupportMultipleWindows(true);
        ws.setJavaScriptCanOpenWindowsAutomatically(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String u = r.getUrl().toString();
                if (u.startsWith("http://") || u.startsWith("https://")) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u))); } catch (Exception e) {}
                return true;
            }
            @Override public void onPageStarted(WebView v, String u, Bitmap f) { bar.setVisibility(View.VISIBLE); }
            @Override public void onPageFinished(WebView v, String u) { bar.setVisibility(View.GONE); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView v, int p) { bar.setProgress(p); if (p>=100) bar.setVisibility(View.GONE); }
            @Override public boolean onCreateWindow(WebView v, boolean d, boolean u, android.os.Message m) {
                WebView t = new WebView(MainActivity.this);
                t.setWebViewClient(new WebViewClient() {
                    @Override public boolean shouldOverrideUrlLoading(WebView vv, WebResourceRequest r) {
                        v.loadUrl(r.getUrl().toString()); return true;
                    }
                });
                ((WebView.WebViewTransport) m.obj).setWebView(t); m.sendToTarget(); return true;
            }
        });
        if (s != null) web.restoreState(s); else web.loadUrl(HOME);
    }
    @Override protected void onSaveInstanceState(Bundle o) { super.onSaveInstanceState(o); web.saveState(o); }
    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }
}
EOF
  $BT/aapt2 compile --dir $work/res -o $work/res.zip
  $BT/aapt2 link -o $work/unsigned.apk -I $AJAR --manifest $work/AndroidManifest.xml \
    --min-sdk-version 24 --target-sdk-version 36 --version-code 3 --version-name 2.0 $work/res.zip
  javac -source 17 -target 17 -cp $AJAR -d $work/classes $srcdir/MainActivity.java
  $BT/d8 --lib $AJAR --min-api 24 --output $work/dex $(find $work/classes -name '*.class')
  # classes.dex must sit at the APK root, not under dex/ — otherwise Android
  # rejects the package as invalid.
  (cd $work/dex && zip -q ../unsigned.apk classes.dex)
  $BT/zipalign -f -p 4 $work/unsigned.apk $work/aligned.apk
  $BT/apksigner sign --ks $ROOT/android/hari-grooming.keystore --ks-key-alias hari-grooming \
    --ks-pass pass:$PW --key-pass pass:$PW --out $out $work/aligned.apk
  $BT/apksigner verify --print-certs $out | head -3
  $BT/aapt dump badging $out | head -4
  ls -lh $out; sha256sum $out
}
build_app customer io.github.hariprasanthx7.grooming.customer "Mudizo" \
  "https://mudizo.vercel.app/customer/" \
  $ROOT/customer/icons/icon-512.png \
  $HOME/workspace/goals/grooming-booking-platform/files/Mudizo-Customer.apk
build_app partner io.github.hariprasanthx7.grooming.partner "Mudizo Partner" \
  "https://mudizo.vercel.app/partner/" \
  $ROOT/partner/icons/icon-512.png \
  $HOME/workspace/goals/grooming-booking-platform/files/Mudizo-Partner.apk
echo ALL_DONE

# AAB via bundletool (proto-format resources)
build_aab() {
  local key=$1 out=$2
  local work=$ROOT/android/webview-$key
  rm -rf $work/module $work/base.zip; mkdir -p $work/module/dex $work/module/manifest
  $BT/aapt2 link --proto-format -o $work/module/base.apk -I $AJAR --manifest $work/AndroidManifest.xml \
    --min-sdk-version 24 --target-sdk-version 36 --version-code 3 --version-name 2.0 $work/res.zip
  cd $work/module && unzip -q -o base.apk && rm base.apk && mv AndroidManifest.xml manifest/ && cp $work/dex/classes.dex dex/ && zip -qr ../base.zip manifest resources.pb res dex
  rm -f $out
  $JAVA_HOME/bin/java -jar $HOME/workspace/android-tools/bundletool.jar build-bundle \
    --modules=$work/base.zip --output=$out
  $JAVA_HOME/bin/jarsigner -keystore $ROOT/android/hari-grooming.keystore -storepass $PW -keypass $PW \
    -sigalg SHA256withRSA -digestalg SHA-256 $out hari-grooming >/dev/null
  $JAVA_HOME/bin/jarsigner -verify $out | head -2
  ls -lh $out; sha256sum $out
}
build_aab customer $HOME/workspace/goals/grooming-booking-platform/files/Mudizo-Customer.aab
build_aab partner $HOME/workspace/goals/grooming-booking-platform/files/Mudizo-Partner.aab
echo AAB_DONE
