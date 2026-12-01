package com.runeditrun.chest;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.app.Instrumentation;
import android.content.Intent;

import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.By;
import androidx.test.uiautomator.BySelector;
import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject2;
import androidx.test.uiautomator.Until;

import org.junit.Test;

import java.io.DataInputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public final class OfflinePinsTest {
    private static final long WAIT = 60_000;
    private static final String NOTES = "Field notes.txt";
    private static final String CHECKLIST = "Site checklist.txt";
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private final UiDevice device = UiDevice.getInstance(instrumentation);

    @Test public void pinFiles() throws Exception {
        String origin = InstrumentationRegistry.getArguments().getString("origin");
        String path = InstrumentationRegistry.getArguments().getString("enrollment");
        HttpURLConnection request = (HttpURLConnection) new URL(origin + path).openConnection();
        request.setConnectTimeout(20_000);
        request.setReadTimeout(20_000);
        byte[] key = new byte[53];
        try (var input = new DataInputStream(request.getInputStream())) {
            input.readFully(key);
        } finally {
            request.disconnect();
        }
        start();
        object(By.text("Connect to Chest"));
        var fields = device.findObjects(By.clazz("android.widget.EditText"));
        fields.get(0).setText(origin);
        fields.get(1).setText(new String(key, StandardCharsets.UTF_8));
        object(By.text("Connect")).click();
        offlineScreen();
        add(NOTES);
        add(CHECKLIST);
    }

    @Test public void openAfterRestart() {
        start();
        offlineScreen();
        object(By.desc("Open offline " + NOTES)).click();
        object(By.text("Chest offline original, café and rain.\nSecond line: 42."));
    }

    @Test public void refuseExpiredGrant() {
        start();
        offlineScreen();
        object(By.desc("Open offline " + NOTES)).click();
        object(By.text("Offline access expired. Connect to Chest and pin the file again."));
        object(By.desc("Open offline " + CHECKLIST)).click();
        object(By.text("Offline checklist: gloves, lamps, spare batteries."));
    }

    @Test public void showCleanCache() {
        start();
        offlineScreen();
        object(By.text("This device was revoked. Offline files are unavailable."));
        object(By.text("No offline files."));
        assertTrue(device.wait(Until.gone(By.desc("Open offline " + CHECKLIST)), WAIT));
    }

    private void start() {
        var target = instrumentation.getTargetContext();
        target.startActivity(new Intent(target, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK));
    }

    private void offlineScreen() {
        object(By.text("Photo uploads"));
        object(By.text("Offline files")).click();
        object(By.text("Pin a file"));
    }

    private void add(String name) {
        object(By.text("Pin a file")).click();
        object(By.text("Field work / Site photos / " + name)).click();
        object(By.desc("Open offline " + name));
    }

    private UiObject2 object(BySelector selector) {
        UiObject2 result = device.wait(Until.findObject(selector), WAIT);
        assertNotNull("Visible Android control " + selector, result);
        return result;
    }
}
