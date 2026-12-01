package com.runeditrun.chest;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.app.Instrumentation;
import android.content.Intent;

import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.By;
import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject2;
import androidx.test.uiautomator.Until;

import org.junit.Test;

import java.net.HttpURLConnection;
import java.net.URL;

public final class SelectPhotosTest {
    private static final long WAIT = 60_000;

    @Test public void enrollAndSelectTwoPhotos() throws Exception {
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        UiDevice device = UiDevice.getInstance(instrumentation);
        String origin = InstrumentationRegistry.getArguments().getString("origin");
        String enrollment = InstrumentationRegistry.getArguments().getString("enrollment");
        HttpURLConnection request = (HttpURLConnection) new URL(origin + enrollment).openConnection();
        request.setConnectTimeout(20_000);
        request.setReadTimeout(20_000);
        String key;
        try (java.io.InputStream input = request.getInputStream()) {
            byte[] bytes = new byte[53];
            new java.io.DataInputStream(input).readFully(bytes);
            key = new String(bytes, java.nio.charset.StandardCharsets.UTF_8);
        } finally {
            request.disconnect();
        }

        instrumentation.getTargetContext().startActivity(new Intent(instrumentation.getTargetContext(), MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        assertTrue("Chest enrollment screen is visible", device.wait(Until.hasObject(By.text("Connect to Chest")), WAIT));
        java.util.List<UiObject2> fields = device.findObjects(By.clazz("android.widget.EditText"));
        fields.get(0).setText(origin);
        fields.get(1).click();
        fields.get(1).setText(key);
        text(device, "Connect").click();

        assertTrue("device enrollment opened the queue", device.wait(Until.hasObject(By.text("Photo uploads")), WAIT));
        text(device, "Field work").click();
        text(device, "Field work / Site photos").click();
        UiObject2 wifi = device.wait(Until.findObject(By.clazz(android.widget.Switch.class)), WAIT);
        assertNotNull("the new-photo Wi-Fi switch is visible", wifi);
        assertTrue("Wi-Fi-only is enabled for this batch", wifi.isChecked());
        text(device, "Choose photos").click();

        UiObject2 roots = device.wait(Until.findObject(By.desc("Show roots")), WAIT);
        assertNotNull("system document picker opened", roots);
        roots.click();
        text(device, "Downloads").click();
        // The image grid can omit filenames on Android 10. List view leaves them visible.
        UiObject2 list = device.wait(Until.findObject(By.desc("List view")), 5_000);
        if (list == null) list = device.findObject(By.res("com.android.documentsui:id/sub_menu_list"));
        if (list != null) list.click();
        text(device, "chest-photo-a.png").longClick();
        text(device, "chest-photo-b.png").click();
        UiObject2 open = device.wait(Until.findObject(By.text(java.util.regex.Pattern.compile("^(open|select)$", java.util.regex.Pattern.CASE_INSENSITIVE))), WAIT);
        assertNotNull("the picker can open the selected photos", open);
        open.click();

        assertTrue(device.wait(Until.hasObject(By.text("Upload queue")), WAIT));
        assertNotNull(text(device, "chest-photo-a.png"));
        assertNotNull(text(device, "chest-photo-b.png"));
    }

    private static UiObject2 text(UiDevice device, String label) {
        UiObject2 result = device.wait(Until.findObject(By.text(label)), WAIT);
        assertNotNull("visible label: " + label, result);
        return result;
    }
}
