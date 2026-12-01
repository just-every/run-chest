package com.runeditrun.chest;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.text.InputType;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.Switch;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final int PICK_PHOTOS = 1;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Runnable redraw = new Runnable() {
        @Override public void run() {
            renderQueue();
            handler.postDelayed(this, 1_000);
        }
    };

    private QueueStore store;
    private LinearLayout page;
    private LinearLayout rows;
    private TextView message;
    private Spinner destination;
    private Button choose;
    private Switch wifi;
    private String rendered = "";
    private ChestConnection.Destination pendingDestination;
    private boolean pendingWifi;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = new QueueStore(this);
        if (saved != null && saved.containsKey("space")) {
            String parent = saved.getString("parent");
            pendingDestination = new ChestConnection.Destination(saved.getString("space"),
                    parent == null ? JSONObject.NULL : parent, saved.getString("label"));
            pendingWifi = saved.getBoolean("wifi");
        }
        if (store.origin().isEmpty()) showConnect(); else showQueue();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (pendingDestination != null) {
            state.putString("space", pendingDestination.space());
            if (pendingDestination.parent() instanceof String parent) state.putString("parent", parent);
            state.putString("label", pendingDestination.label());
            state.putBoolean("wifi", pendingWifi);
        }
    }

    @Override protected void onStart() {
        super.onStart();
        if (rows != null) {
            handler.removeCallbacks(redraw);
            handler.post(redraw);
        }
    }

    @Override protected void onStop() {
        handler.removeCallbacks(redraw);
        super.onStop();
    }

    @Override protected void onDestroy() {
        network.shutdownNow();
        super.onDestroy();
    }

    private void layout(String heading) {
        ScrollView scroll = new ScrollView(this);
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        int padding = dp(20);
        page.setPadding(padding, padding, padding, padding);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            page.setPadding(padding + insets.getSystemWindowInsetLeft(), padding + insets.getSystemWindowInsetTop(),
                    padding + insets.getSystemWindowInsetRight(), padding + insets.getSystemWindowInsetBottom());
            return insets;
        });
        scroll.setFillViewport(true);
        scroll.addView(page);
        setContentView(scroll);
        page.addView(text(heading, 28));
        message = text("", 15);
        message.setAccessibilityLiveRegion(TextView.ACCESSIBILITY_LIVE_REGION_POLITE);
    }

    private void showConnect() {
        layout("Connect to Chest");
        page.addView(text("In your company’s Chest, open Sync devices and create an Android device key.", 16));
        EditText url = new EditText(this);
        url.setHint("Chest address");
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        page.addView(url);
        EditText key = new EditText(this);
        key.setHint("Android device key");
        key.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        // The one-time credential stays out of saved view state and autofill.
        key.setSaveEnabled(false);
        key.setImportantForAutofill(EditText.IMPORTANT_FOR_AUTOFILL_NO);
        if (Build.VERSION.SDK_INT >= 30) key.setImportantForContentCapture(EditText.IMPORTANT_FOR_CONTENT_CAPTURE_NO);
        key.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        page.addView(key);
        Button connect = button("Connect");
        page.addView(connect);
        page.addView(message);
        connect.setOnClickListener(view -> {
            String origin;
            try {
                origin = ChestConnection.origin(this, url.getText().toString());
            } catch (IllegalArgumentException failure) {
                message.setText("Enter your Chest HTTPS address without a page path.");
                return;
            }
            String token = key.getText().toString().trim();
            if (!token.matches("chest_dev_[A-Za-z0-9_-]{43}")) {
                message.setText("Enter the Android device key from Sync devices.");
                return;
            }
            connect.setEnabled(false);
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(key.getWindowToken(), 0);
            message.setText("Connecting…");
            network.execute(() -> {
                try {
                    List<ChestConnection.Destination> available = new ChestConnection(this, origin, token, false).destinations();
                    store.connect(origin, token);
                    runOnUiThread(() -> {
                        if (isDestroyed()) return;
                        key.setText("");
                        showQueue();
                        showDestinations(available);
                    });
                } catch (Exception failure) {
                    runOnUiThread(() -> {
                        connect.setEnabled(true);
                        message.setText(connectionMessage(failure));
                    });
                }
            });
        });
    }

    private void showQueue() {
        layout("Photo uploads");
        page.addView(text(store.origin(), 14));
        TextView destinationLabel = text("Upload destination", 16);
        destination = new Spinner(this);
        destination.setId(android.view.View.generateViewId());
        destinationLabel.setLabelFor(destination.getId());
        page.addView(destinationLabel);
        page.addView(destination);
        Button refresh = button("Refresh destinations");
        refresh.setOnClickListener(view -> refreshDestinations());
        page.addView(refresh);
        wifi = new Switch(this);
        wifi.setText("Wait for Wi-Fi for new photos");
        wifi.setChecked(store.wifiDefault());
        wifi.setOnCheckedChangeListener((view, checked) -> store.setWifiDefault(checked));
        page.addView(wifi, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)));
        choose = button("Choose photos");
        choose.setEnabled(false);
        choose.setOnClickListener(view -> pickPhotos());
        page.addView(choose);
        Button offline = button("Offline files");
        offline.setOnClickListener(view -> startActivity(new Intent(this, OfflineActivity.class)));
        page.addView(offline);
        page.addView(message);
        page.addView(text("Upload queue", 21));
        rows = new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        page.addView(rows);
        try {
            for (QueueStore.Photo photo : store.list()) {
                if (photo.needsWork()) PhotoUpload.schedule(this, photo, false);
                if (photo.state().equals("complete")) store.snapshot(photo).delete();
            }
        } catch (JSONException failure) {
            message.setText("Couldn’t read this device’s queue.");
        }
        if (store.lastDestination() != null) showDestinations(Collections.singletonList(store.lastDestination()));
        handler.removeCallbacks(redraw);
        handler.post(redraw);
        refreshDestinations();
    }

    private void refreshDestinations() {
        message.setText("Loading destinations…");
        network.execute(() -> {
            try {
                final List<ChestConnection.Destination> available =
                        new ChestConnection(this, store.origin(), store.token(), false).destinations();
                runOnUiThread(() -> { if (!isDestroyed()) showDestinations(available); });
            } catch (Exception failure) {
                runOnUiThread(() -> message.setText(connectionMessage(failure)));
            }
        });
    }

    private void showDestinations(List<ChestConnection.Destination> available) {
        ChestConnection.Destination previous = destination.getSelectedItem() instanceof ChestConnection.Destination current
                ? current : store.lastDestination();
        ArrayAdapter<ChestConnection.Destination> adapter = new ArrayAdapter<>(this,
                android.R.layout.simple_spinner_item, available);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        destination.setAdapter(adapter);
        if (previous != null && available.contains(previous)) destination.setSelection(available.indexOf(previous));
        choose.setEnabled(!available.isEmpty());
        message.setText(available.isEmpty() ? "No writable destinations." : "");
    }

    private void pickPhotos() {
        pendingDestination = (ChestConnection.Destination) destination.getSelectedItem();
        pendingWifi = wifi.isChecked();
        Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("image/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(pick, PICK_PHOTOS);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_PHOTOS || result != RESULT_OK || data == null || pendingDestination == null) return;
        ClipData clip = data.getClipData();
        Set<Uri> selected = new LinkedHashSet<>();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) selected.add(clip.getItemAt(i).getUri());
        } else if (data.getData() != null) {
            selected.add(data.getData());
        }
        int failed = 0;
        for (Uri uri : selected) {
            try {
                QueueStore.Photo photo = store.add(uri, displayName(uri), pendingDestination, pendingWifi);
                PhotoUpload.schedule(this, photo, false);
            } catch (IOException | JSONException | SecurityException failure) {
                failed++;
            }
        }
        if (failed < selected.size()) store.setLastDestination(pendingDestination);
        pendingDestination = null;
        message.setText(failed == 0 ? "" : failed + " selected photo(s) couldn’t be added. Choose them again.");
        renderQueue();
    }

    private String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getString(0);
        }
        return "Photo-" + java.util.UUID.randomUUID();
    }

    private void renderQueue() {
        if (rows == null) return;
        try {
            List<QueueStore.Photo> photos = store.list();
            boolean wifiAvailable = ChestConnection.network(this, true) != null;
            boolean connected = ChestConnection.network(this, false) != null;
            StringBuilder signature = new StringBuilder().append(wifiAvailable).append(connected);
            for (QueueStore.Photo photo : photos) signature.append(photo.data);
            if (signature.toString().equals(rendered)) return;
            rendered = signature.toString();
            rows.removeAllViews();
            if (photos.isEmpty()) rows.addView(text("No photos queued.", 16));
            for (QueueStore.Photo photo : photos) addRow(photo, wifiAvailable, connected);
        } catch (JSONException failure) {
            message.setText("Couldn’t read this device’s queue.");
        }
    }

    private void addRow(QueueStore.Photo photo, boolean wifiAvailable, boolean connected) {
        TextView title = text(photo.name(), 18);
        title.setPadding(0, dp(14), 0, 0);
        rows.addView(title);
        rows.addView(text(photo.label(), 14));
        int percent = photo.size() == 0 ? 0 : (int) (100 * photo.received() / photo.size());
        ProgressBar progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setProgress(percent);
        progress.setContentDescription(photo.name() + " progress");
        rows.addView(progress);
        String status = switch (photo.state()) {
            case "complete" -> "Uploaded";
            case "error" -> photo.data.optString("error");
            default -> {
                if (photo.wifiOnly() && !wifiAvailable) yield "Waiting for Wi-Fi";
                if (!connected) yield "Waiting for a network";
                if (photo.state().equals("retry")) yield "Retrying";
                if (photo.state().equals("uploading")) yield percent == 100 ? "Verifying original" : "Uploading";
                yield "Queued";
            }
        };
        rows.addView(text(percent + "% · " + status, 16));
        if (!photo.needsWork()) {
            LinearLayout actions = new LinearLayout(this);
            if (photo.state().equals("error")) {
                Button retry = button("Retry");
                retry.setOnClickListener(view -> {
                    try {
                        photo.data.put("state", "queued").remove("error");
                        store.save(photo);
                        PhotoUpload.schedule(this, photo, true);
                        renderQueue();
                    } catch (IOException | JSONException failure) {
                        message.setText("Couldn’t update this device’s queue.");
                    }
                });
                actions.addView(retry);
            }
            Button remove = button("Remove from list");
            remove.setOnClickListener(view -> {
                try {
                    store.dismiss(photo);
                    renderQueue();
                } catch (IOException | JSONException failure) {
                    message.setText("Couldn’t update this device’s queue.");
                }
            });
            actions.addView(remove);
            rows.addView(actions);
        }
    }

    private String connectionMessage(Exception failure) {
        if (failure instanceof ChestConnection.Refused || failure instanceof ChestConnection.Waiting) return failure.getMessage();
        return "Couldn’t connect to Chest. Check the address and your network.";
    }

    private TextView text(String value, int size) {
        TextView text = new TextView(this);
        text.setText(value);
        text.setTextSize(size);
        return text;
    }

    private Button button(String label) {
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText(label);
        return button;
    }

    private int dp(int size) { return Math.round(size * getResources().getDisplayMetrics().density); }
}
