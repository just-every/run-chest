package com.runeditrun.chest;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class ConnectionStore {
    private static final String KEY = "chest.android.device";
    static final String AUTHORITY = BuildConfig.APPLICATION_ID + ".documents";
    static final String STATUS = "status";
    final SharedPreferences settings;
    private final Context context;

    ConnectionStore(Context context) {
        this.context = context;
        settings = context.getSharedPreferences("connection", Context.MODE_PRIVATE);
    }

    String id() {
        return settings.getString("id", "");
    }

    String origin() {
        return settings.getString("origin", "");
    }

    private static synchronized SecretKey key() throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey secret = (SecretKey) store.getKey(KEY, null);
        if (secret != null) return secret;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    ChestConnection current() throws IOException {
        var values = settings.getAll();
        String id = (String) values.get("id");
        if (id == null) throw new IOException("Connect your Chest in the Android app.");
        String origin = (String) values.get("origin");
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, decode((String) values.get("iv"))));
            cipher.updateAAD((id + "\n" + origin).getBytes(StandardCharsets.UTF_8));
            String token = new String(cipher.doFinal(decode((String) values.get("sealed"))), StandardCharsets.UTF_8);
            return new ChestConnection(id, origin, token);
        } catch (GeneralSecurityException | IllegalArgumentException e) {
            throw new IOException("Reconnect your Chest in the Android app.");
        }
    }

    void connect(String id, String origin, String token) throws IOException {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD((id + "\n" + origin).getBytes(StandardCharsets.UTF_8));
            byte[] sealed = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
            if (!settings.edit().putString("id", id).putString("origin", origin)
                    .putString("iv", encode(cipher.getIV())).putString("sealed", encode(sealed))
                    .remove(STATUS).commit()) throw new IOException("Chest could not store this connection.");
            notifyPicker();
        } catch (GeneralSecurityException e) {
            throw new IOException("Chest could not protect this device key.");
        }
    }

    void disconnect() throws IOException {
        if (!settings.edit().clear().commit()) throw new IOException("Chest could not remove this connection.");
        notifyPicker();
    }

    void status(String id, String message) {
        if (id.equals(id())) settings.edit().putString(STATUS, message).apply();
    }

    void changed(String id, String item) {
        Uri document = DocumentsContract.buildDocumentUri(AUTHORITY, id + "/item/" + item);
        context.getContentResolver().notifyChange(document, null);
    }

    private void notifyPicker() {
        context.getContentResolver().notifyChange(DocumentsContract.buildRootsUri(AUTHORITY), null);
    }

    private static byte[] decode(String text) {
        return Base64.decode(text, Base64.NO_WRAP);
    }

    private static String encode(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.NO_WRAP);
    }
}
