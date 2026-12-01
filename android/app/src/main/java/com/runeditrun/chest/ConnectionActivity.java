package com.runeditrun.chest;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.IOException;
import java.util.UUID;

public final class ConnectionActivity extends Activity {
    private ConnectionStore store;
    private TextView status;
    private EditText address;
    private EditText key;
    private Button connect;
    private Button disconnect;
    private final SharedPreferences.OnSharedPreferenceChangeListener listener = (prefs, name) -> showStatus();

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        store = new ConnectionStore(this);
        ScrollView scroll = new ScrollView(this);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int margin = Math.round(24 * getResources().getDisplayMetrics().density);
        content.setPadding(margin, margin, margin, margin);
        scroll.addView(content);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            scroll.setOnApplyWindowInsetsListener((view, insets) -> {
                var bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        setContentView(scroll);

        TextView title = text(content, "Chest document picker");
        title.setTextSize(26);
        text(content, "In Chest on the web, open Sync devices and create an Android key. "
                + "Enter it here to open Chest from another app’s file picker.");
        address = field(content, "Chest address", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(store.origin());
        key = field(content, "Android key", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        key.setSaveEnabled(false);
        key.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);

        connect = new Button(this);
        connect.setText("Connect");
        connect.setOnClickListener(view -> connect());
        content.addView(connect);

        disconnect = new Button(this);
        disconnect.setText("Disconnect");
        disconnect.setOnClickListener(view -> {
            try {
                store.disconnect();
                status.setText("Disconnected. To revoke this key, open Sync devices in Chest on the web.");
                disconnect.setEnabled(false);
            } catch (IOException e) {
                status.setText("Could not disconnect. Try again.");
            }
        });
        content.addView(disconnect);
        status = text(content, "");
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    }

    @Override protected void onStart() {
        super.onStart();
        store.settings.registerOnSharedPreferenceChangeListener(listener);
        showStatus();
    }

    @Override protected void onStop() {
        store.settings.unregisterOnSharedPreferenceChangeListener(listener);
        super.onStop();
    }

    private void showStatus() {
        boolean connected = !store.id().isEmpty();
        disconnect.setEnabled(connected);
        status.setText(store.settings.getString(ConnectionStore.STATUS,
                connected ? "Connected. Choose Chest in Android’s file picker." : "Connect to a Chest installation."));
    }

    private void connect() {
        final ChestConnection connection;
        final String token = key.getText().toString().trim();
        try {
            connection = new ChestConnection(UUID.randomUUID().toString(), address.getText().toString(), token);
        } catch (IllegalArgumentException e) {
            status.setText("Enter a valid Chest address and Android key.");
            return;
        }
        connect.setEnabled(false);
        disconnect.setEnabled(false);
        status.setText("Connecting…");
        new Thread(() -> {
            String failure = null;
            try {
                connection.check();
                store.connect(connection.id, connection.origin, token);
            } catch (ChestConnection.Refused e) {
                failure = e.getMessage();
            } catch (IOException e) {
                failure = "Could not connect. Check the address and device network.";
            }
            String result = failure;
            runOnUiThread(() -> {
                connect.setEnabled(true);
                showStatus();
                if (result == null) key.setText("");
                else status.setText(result);
            });
        }, "Chest connection").start();
    }

    private TextView text(LinearLayout content, String label) {
        TextView view = new TextView(this);
        view.setText(label);
        view.setTextSize(16);
        content.addView(view);
        return view;
    }

    private EditText field(LinearLayout content, String label, int type) {
        TextView caption = text(content, label);
        EditText input = new EditText(this);
        input.setId(View.generateViewId());
        caption.setLabelFor(input.getId());
        input.setHint(label);
        input.setSingleLine(true);
        input.setInputType(type);
        content.addView(input);
        return input;
    }
}
