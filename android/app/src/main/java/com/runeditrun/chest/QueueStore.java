package com.runeditrun.chest;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

final class QueueStore {
    private static final String KEY_ALIAS = "chest-device-credential";
    private final Context context;
    private final SharedPreferences queue;
    private final SharedPreferences settings;

    QueueStore(Context context) {
        this.context = context.getApplicationContext();
        queue = context.getSharedPreferences("photo-queue", Context.MODE_PRIVATE);
        settings = context.getSharedPreferences("chest-settings", Context.MODE_PRIVATE);
    }

    static final class Photo {
        final JSONObject data;

        Photo(JSONObject data) { this.data = data; }

        String id() { return data.optString("id"); }
        String name() { return data.optString("name"); }
        String label() { return data.optString("label"); }
        String state() { return data.optString("state"); }
        boolean wifiOnly() { return data.optBoolean("wifi"); }
        long size() { return data.optLong("size"); }
        long received() { return data.optLong("received"); }
        boolean needsWork() { return !state().equals("complete") && !state().equals("error"); }
    }

    Photo add(Uri source, String name, ChestConnection.Destination destination, boolean wifi)
            throws IOException, JSONException {
        synchronized (QueueStore.class) {
            context.getContentResolver().takePersistableUriPermission(source, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Photo photo = new Photo(new JSONObject()
                    .put("id", UUID.randomUUID().toString()).put("created", System.currentTimeMillis())
                    .put("uri", source.toString()).put("name", name).put("wifi", wifi)
                    .put("space", destination.space()).put("parent", destination.parent())
                    .put("label", destination.label()).put("state", "queued"));
            try {
                save(photo);
            } catch (IOException failure) {
                releaseIfUnused(source.toString());
                throw failure;
            }
            return photo;
        }
    }

    Photo get(String id) throws JSONException {
        String stored = queue.getString(id, null);
        return stored == null ? null : new Photo(new JSONObject(stored));
    }

    List<Photo> list() throws JSONException {
        List<Photo> photos = new ArrayList<>();
        for (Object value : queue.getAll().values()) {
            photos.add(new Photo(new JSONObject((String) value)));
        }
        photos.sort(Comparator.comparingLong((Photo photo) -> photo.data.optLong("created")).thenComparing(Photo::id));
        return photos;
    }

    void save(Photo photo) throws IOException {
        if (!queue.edit().putString(photo.id(), photo.data.toString()).commit()) {
            throw new IOException("Couldn't save the queue on this device.");
        }
    }

    void forgetSource(Photo photo) throws IOException, JSONException {
        synchronized (QueueStore.class) {
            String uri = photo.data.optString("uri");
            photo.data.remove("uri");
            save(photo);
            releaseIfUnused(uri);
        }
    }

    void dismiss(Photo photo) throws IOException, JSONException {
        synchronized (QueueStore.class) {
            if (!queue.edit().remove(photo.id()).commit()) throw new IOException("Couldn't update the photo queue.");
            releaseIfUnused(photo.data.optString("uri"));
            snapshot(photo).delete();
        }
    }

    private void releaseIfUnused(String uri) throws JSONException {
        if (uri.isEmpty()) return;
        for (Photo photo : list()) {
            if (uri.equals(photo.data.optString("uri"))) return;
        }
        try {
            context.getContentResolver().releasePersistableUriPermission(Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // The provider can revoke the grant independently.
        }
    }

    File snapshot(Photo photo) {
        return new File(context.getNoBackupFilesDir(), photo.id() + ".photo");
    }

    boolean wifiDefault() { return settings.getBoolean("wifi", true); }
    void setWifiDefault(boolean wifi) { settings.edit().putBoolean("wifi", wifi).apply(); }
    String origin() { return settings.getString("origin", ""); }

    ChestConnection.Destination lastDestination() {
        String space = settings.getString("lastSpace", null);
        if (space == null) return null;
        String parent = settings.getString("lastParent", null);
        return new ChestConnection.Destination(space, parent == null ? JSONObject.NULL : parent, settings.getString("lastLabel", ""));
    }

    void setLastDestination(ChestConnection.Destination destination) {
        settings.edit().putString("lastSpace", destination.space()).putString("lastLabel", destination.label())
                .putString("lastParent", destination.parent() instanceof String parent ? parent : null).apply();
    }

    void connect(String origin, String token) throws GeneralSecurityException, IOException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
        String ciphertext = Base64.encodeToString(cipher.doFinal(token.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        String iv = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP);
        if (!settings.edit().putString("origin", origin).putString("credential", ciphertext).putString("iv", iv).commit()) {
            throw new IOException("Couldn't save this device's connection.");
        }
    }

    String token() throws GeneralSecurityException, IOException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(settings.getString("iv", ""), Base64.NO_WRAP)));
        cipher.updateAAD(origin().getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(Base64.decode(settings.getString("credential", ""), Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    private static synchronized SecretKey key() throws GeneralSecurityException, IOException {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        SecretKey existing = (SecretKey) keys.getKey(KEY_ALIAS, null);
        if (existing != null) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return generator.generateKey();
    }
}
