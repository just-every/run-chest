package com.runeditrun.chest;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.DataInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.text.DateFormat;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class OfflineActivity extends Activity {
    private final ExecutorService tasks = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable check = new Runnable() {
        @Override public void run() {
            if (previewPin != null) {
                try {
                    cache.demandReadable(previewPin);
                } catch (IOException failure) {
                    dismissPreview();
                    message.setText(failure.getMessage());
                }
            }
            if (pending == 0) submit(() -> {}, false);
            handler.postDelayed(this, 3_000);
        }
    };

    private LinearLayout rows;
    private TextView message;
    private Button browse;
    private PinnedFiles cache;
    private ChestConnection connection;
    private int pending;
    private boolean visible;
    private String rendered;
    private AlertDialog preview;
    private PinnedFiles.Pin previewPin;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        ScrollView scroll = new ScrollView(this);
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(20 * getResources().getDisplayMetrics().density);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            page.setPadding(padding + insets.getSystemWindowInsetLeft(), padding + insets.getSystemWindowInsetTop(),
                    padding + insets.getSystemWindowInsetRight(), padding + insets.getSystemWindowInsetBottom());
            return insets;
        });
        page.addView(text("Offline files", 28));
        page.addView(text("Pin files up to 16 MB for 24 hours of offline reading.", 16));
        browse = button("Pin a file");
        browse.setOnClickListener(view -> submit(this::chooseFile, true));
        page.addView(browse);
        message = text("", 16);
        message.setAccessibilityLiveRegion(TextView.ACCESSIBILITY_LIVE_REGION_POLITE);
        page.addView(message);
        rows = new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        page.addView(rows);
        scroll.addView(page);
        setContentView(scroll);
        QueueStore settings = new QueueStore(this);
        try {
            String token = settings.token();
            cache = new PinnedFiles(this, settings.origin(), token);
            connection = new ChestConnection(this, settings.origin(), token, false);
        } catch (Exception failure) {
            browse.setEnabled(false);
            message.setText("Connect this device to Chest to pin files.");
        }
    }

    @Override protected void onResume() {
        super.onResume();
        visible = true;
        if (cache != null) {
            submit(() -> { if (cache.needsCheck()) checkIfReachable(); }, false);
            handler.post(check);
        }
    }

    @Override protected void onPause() {
        visible = false;
        handler.removeCallbacks(check);
        dismissPreview();
        super.onPause();
    }

    @Override protected void onDestroy() {
        tasks.shutdownNow();
        super.onDestroy();
    }

    private void dismissPreview() {
        if (preview != null) preview.dismiss();
        preview = null;
        previewPin = null;
    }

    private void chooseFile() throws Exception {
        cache.demandUnlocked();
        OfflineCacheCheck.refresh(connection, cache);
        cache.demandUnlocked();
        List<ChestConnection.OfflineFile> files = connection.offlineFiles();
        runOnUiThread(() -> {
            if (!visible || isDestroyed()) return;
            if (files.isEmpty()) {
                message.setText("No files are available to pin.");
                return;
            }
            AlertDialog picker = new AlertDialog.Builder(this).setTitle("Pin for offline use")
                    .setItems(files.stream().map(ChestConnection.OfflineFile::label).toArray(String[]::new),
                            (dialog, position) -> submit(() -> pin(files.get(position)), true))
                    .setNegativeButton("Cancel", null).create();
            picker.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            picker.show();
        });
    }

    private void pin(ChestConnection.OfflineFile file) throws Exception {
        cache.save(file, connection.download(file));
        OfflineCacheCheck.schedule(this);
        runOnUiThread(() -> message.setText("Pinned " + file.name() + " for offline use."));
    }

    private void checkIfReachable() throws Exception {
        try {
            OfflineCacheCheck.refresh(connection, cache);
        } catch (ChestConnection.Refused failure) {
            throw failure;
        } catch (IOException unavailable) {
            // A previously issued grant remains usable when the server cannot be reached.
        }
    }

    private void open(PinnedFiles.Pin pin) throws Exception {
        checkIfReachable();
        cache.demandReadable(pin);
        try {
            connection.checkDownload(pin);
        } catch (ChestConnection.Refused failure) {
            if (failure.status == 403 || failure.status == 404) cache.remove(pin);
            if (failure.status == 401) checkIfReachable();
            throw failure;
        } catch (IOException unavailable) {
            // Open under the unexpired local grant if the server cannot be reached.
        }
        cache.demandReadable(pin);
        var uri = OfflineFileProvider.uri(this, pin);
        if (pin.mediaType().equals("text/plain") && pin.size() <= 64 * 1024) {
            byte[] contents = new byte[pin.size()];
            try (var input = new DataInputStream(getContentResolver().openInputStream(uri))) {
                input.readFully(contents);
            }
            String value = new String(contents, StandardCharsets.UTF_8);
            Arrays.fill(contents, (byte) 0);
            runOnUiThread(() -> {
                if (!visible || isDestroyed()) return;
                try {
                    cache.demandReadable(pin);
                } catch (IOException failure) {
                    message.setText(failure.getMessage());
                    return;
                }
                dismissPreview();
                previewPin = pin;
                preview = new AlertDialog.Builder(this).setTitle(pin.name()).setMessage(value)
                        .setPositiveButton("Close", null).create();
                preview.setOnDismissListener(dialog -> { preview = null; previewPin = null; });
                preview.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                preview.show();
            });
            return;
        }
        Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, pin.mediaType())
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        view.setClipData(ClipData.newRawUri(pin.name(), uri));
        runOnUiThread(() -> {
            if (!visible || isDestroyed()) return;
            try {
                startActivity(view);
            } catch (android.content.ActivityNotFoundException failure) {
                message.setText("Install an Android viewer for this file type.");
            }
        });
    }

    private interface Task { void run() throws Exception; }

    private void submit(Task action, boolean userAction) {
        if (isDestroyed() || pending > 0 && !userAction) return;
        pending++;
        if (userAction) message.setText("");
        tasks.execute(() -> {
            String error = "";
            try {
                action.run();
            } catch (Exception failure) {
                if (userAction) error = describe(failure);
            }
            List<PinnedFiles.Pin> pins = Collections.emptyList();
            try {
                pins = cache.list();
            } catch (IOException failure) {
                if (error.isEmpty()) error = failure.getMessage();
            }
            String notice = error;
            List<PinnedFiles.Pin> result = pins;
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                pending--;
                if (!notice.isEmpty()) message.setText(notice);
                render(result);
            });
        });
    }

    private String describe(Exception failure) {
        if (cache.revoked()) return "This device was revoked. Offline files are unavailable.";
        if (failure instanceof ChestConnection.Refused refusal) {
            return switch (refusal.code) {
                case "access_required", "download_restricted", "not_found", "version_not_found" ->
                        "You can’t pin this version. Refresh the list or check your download access in Chest.";
                case "offline_file_too_large" -> "The file is too large to pin.";
                case "activity_device_paused" -> "This device is paused. Check Upload protection in Chest.";
                default -> "Chest couldn’t check offline access (HTTP " + refusal.status + ").";
            };
        }
        if (failure instanceof IOException) return failure.getMessage();
        return "Chest couldn’t read this offline file.";
    }

    private void render(List<PinnedFiles.Pin> pins) {
        boolean revoked = cache.revoked();
        browse.setEnabled(!revoked);
        if (revoked) message.setText("This device was revoked. Offline files are unavailable.");
        StringBuilder state = new StringBuilder().append(revoked);
        for (PinnedFiles.Pin pin : pins) state.append(pin).append(cache.expired(pin));
        if (state.toString().equals(rendered)) return;
        rendered = state.toString();
        rows.removeAllViews();
        if (pins.isEmpty()) rows.addView(text("No offline files.", 16));
        for (PinnedFiles.Pin pin : pins) {
            rows.addView(text(pin.name(), 20));
            String expiry = cache.expired(pin) ? "Offline access expired"
                    : "Available until " + DateFormat.getDateTimeInstance().format(new Date(pin.expiresAt()));
            rows.addView(text(expiry, 15));
            Button open = button("Open offline");
            open.setContentDescription("Open offline " + pin.name());
            open.setOnClickListener(view -> submit(() -> open(pin), true));
            rows.addView(open);
            Button remove = button("Remove pin");
            remove.setContentDescription("Remove pin " + pin.name());
            remove.setOnClickListener(view -> submit(() -> cache.remove(pin), true));
            rows.addView(remove);
        }
    }

    private Button button(String label) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        return button;
    }

    private TextView text(String label, int size) {
        TextView text = new TextView(this);
        text.setText(label);
        text.setTextSize(size);
        return text;
    }
}
