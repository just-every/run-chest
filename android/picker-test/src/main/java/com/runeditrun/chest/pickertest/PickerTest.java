package com.runeditrun.chest.pickertest;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Intent;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.system.ErrnoException;
import android.system.Os;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONObject;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.function.Predicate;

public final class PickerTest extends Instrumentation {
    private static final String CHEST_APP = "com.runeditrun.chest.debug";
    private static final String AUTHORITY = CHEST_APP + ".documents";
    private String origin;
    private UiAutomation ui;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        origin = "http://127.0.0.1:" + Integer.parseInt(arguments.getString("port"));
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            ui = getUiAutomation();
            roundTrip();
            result.putString("stream", "MOBILE-003 picker journey passed\n");
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("stream", error.getClass().getSimpleName() + ": " + error.getMessage() + "\n");
            finish(Activity.RESULT_CANCELED, result);
        }
    }

    private void roundTrip() throws Exception {
        JSONObject fixture = control("fixture");
        Intent connect = new Intent().setComponent(
                new ComponentName(CHEST_APP, "com.runeditrun.chest.ConnectionActivity"));
        getTargetContext().startActivity(connect.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        fill("Chest address", origin);
        fill("Android key", fixture.getString("key"));
        click("Connect");
        waitFor(label("Connected. Choose Chest in Android’s file picker."), "connected status");

        EditorActivity editor = (EditorActivity) startActivitySync(
                new Intent(getTargetContext(), EditorActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        editor.openPicker();
        click("Show roots");
        click("Chest");
        click("Picker team");
        click("Project files");
        waitFor(label("Picker fixture.txt"), "editable fixture");
        check(find(ui.getRootInActiveWindow(), label("Hidden fixture.txt")) == null,
                "Picker displayed a restricted file");
        click("Picker fixture.txt");

        Uri uri = editor.selectedFile();
        check(AUTHORITY.equals(uri.getAuthority()), "Picker did not grant a Chest URI");
        check(DocumentsContract.getDocumentId(uri).endsWith("/item/" + fixture.getString("item")),
                "Picker URI did not identify the created Chest item");
        ContentResolver files = editor.getContentResolver();
        try (var input = files.openInputStream(uri)) {
            byte[] data = new byte[128];
            int count = input.read(data);
            check(count > 0 && new String(data, 0, count, StandardCharsets.UTF_8).equals(fixture.getString("original"))
                    && input.read() == -1, "Picker returned the wrong original bytes");
        }
        // The caller never has the provider permission. The picker URI alone allows this new save.
        byte[] edited = fixture.getString("edit").getBytes(StandardCharsets.UTF_8);
        try (ParcelFileDescriptor handle = files.openFileDescriptor(uri, "rwt")) {
            check(Os.write(handle.getFileDescriptor(), edited, 0, edited.length) == edited.length,
                    "Editor did not write the complete fixture");
        }
        control("saved");

        // Start an edit while the URI and Chest grant still work, then revoke on the server.
        // The open Android handle must not authorize a second publication.
        try (ParcelFileDescriptor handle = files.openFileDescriptor(uri, "rw")) {
            control("revoke");
            byte[] refused = "This must never become a version".getBytes(StandardCharsets.UTF_8);
            check(Os.write(handle.getFileDescriptor(), refused, 0, refused.length) == refused.length,
                    "Editor did not stage the second save");
            try {
                Os.fsync(handle.getFileDescriptor());
                throw new AssertionError("Chest accepted a save after the file share was revoked");
            } catch (ErrnoException expected) {
                check(expected.errno == android.system.OsConstants.EACCES, "The revoked save did not report access denial");
            }
        }
        try (ParcelFileDescriptor ignored = files.openFileDescriptor(uri, "r")) {
            throw new AssertionError("The already-granted URI opened after the share was revoked");
        } catch (FileNotFoundException expected) {
            control("refused");
        }
    }

    private JSONObject control(String step) throws Exception {
        HttpURLConnection request = (HttpURLConnection) new URL(origin + "/__test/" + step).openConnection();
        request.setConnectTimeout(10_000);
        request.setReadTimeout(40_000);
        try {
            if (request.getResponseCode() != 200) throw new IOException("Worker fixture step failed: " + step);
            try (var input = request.getInputStream(); var output = new java.io.ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                for (int n; (n = input.read(buffer)) != -1;) output.write(buffer, 0, n);
                return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            request.disconnect();
        }
    }

    private void fill(String hint, String value) {
        AccessibilityNodeInfo field = waitFor(node -> node.isEditable() && hint.contentEquals(
                node.getHintText() == null ? "" : node.getHintText()), hint + " field");
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        check(field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args), "Could not fill " + hint);
    }

    private void click(String title) {
        AccessibilityNodeInfo node = waitFor(label(title), title);
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        for (AccessibilityNodeInfo target = node; target != null; target = target.getParent()) {
            if (target.isClickable() && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return;
        }
        // Some DocumentsUI versions handle rows using touch without an accessibility click action.
        check(!bounds.isEmpty(), "No visible target for " + title);
        long down = SystemClock.uptimeMillis();
        for (int action : new int[]{MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP}) {
            MotionEvent event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    bounds.exactCenterX(), bounds.exactCenterY(), 0);
            event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            boolean sent = ui.injectInputEvent(event, true);
            event.recycle();
            check(sent, "Could not tap " + title);
        }
    }

    private AccessibilityNodeInfo waitFor(Predicate<AccessibilityNodeInfo> match, String description) {
        long end = SystemClock.uptimeMillis() + 35_000;
        while (SystemClock.uptimeMillis() < end) {
            AccessibilityNodeInfo found = find(ui.getRootInActiveWindow(), match);
            if (found != null) return found;
            SystemClock.sleep(150);
        }
        throw new AssertionError("Timed out waiting for " + description);
    }

    private static Predicate<AccessibilityNodeInfo> label(String text) {
        return node -> node.isVisibleToUser() && (node.getText() != null && text.equalsIgnoreCase(node.getText().toString())
                || node.getContentDescription() != null && text.equalsIgnoreCase(node.getContentDescription().toString()));
    }

    private static AccessibilityNodeInfo find(AccessibilityNodeInfo node, Predicate<AccessibilityNodeInfo> match) {
        if (node == null || match.test(node)) return node;
        for (int n = 0; n < node.getChildCount(); n++) {
            AccessibilityNodeInfo result = find(node.getChild(n), match);
            if (result != null) return result;
        }
        return null;
    }

    private static void check(boolean condition, String description) {
        if (!condition) throw new AssertionError(description);
    }
}
