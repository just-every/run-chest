package com.runeditrun.chest.pickertest;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;

public final class EditorActivity extends Activity {
    private final ArrayBlockingQueue<Intent> results = new ArrayBlockingQueue<>(1);

    void openPicker() {
        runOnUiThread(() -> startActivityForResult(
                new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("text/plain"), 1));
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        results.add(resultCode == RESULT_OK && result != null ? result : new Intent());
    }

    Uri selectedFile() throws InterruptedException {
        Intent result = results.poll(30, TimeUnit.SECONDS);
        if (result == null || result.getData() == null) throw new AssertionError("Picker returned no file");
        return result.getData();
    }
}
