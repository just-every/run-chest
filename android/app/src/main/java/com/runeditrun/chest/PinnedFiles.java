package com.runeditrun.chest;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.SystemClock;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class PinnedFiles {
    static final int MAX_BYTES = 16 * 1024 * 1024;
    static final long GRANT_MS = 24 * 60 * 60 * 1000L;
    private static final int MAX_METADATA = 16 * 1024;
    private static final Object LOCK = new Object();
    private static final String ID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
    private final Context context;
    private final File folder;
    private final String alias;

    record Pin(String item, String handle, String version, String name, String mediaType, int size,
               long expiresAt, long wallDeadline, long elapsedDeadline, int boot) {}

    PinnedFiles(Context context, String origin, String token) throws GeneralSecurityException {
        this.context = context.getApplicationContext();
        byte[] scope = MessageDigest.getInstance("SHA-256")
                .digest((origin + "\n" + token).getBytes(StandardCharsets.UTF_8));
        String binding = Base64.encodeToString(scope, Base64.NO_WRAP | Base64.URL_SAFE | Base64.NO_PADDING);
        folder = new File(new File(context.getNoBackupFilesDir(), "offline-pins"), binding);
        alias = "chest-offline-" + binding;
    }

    static PinnedFiles current(Context context) throws GeneralSecurityException, IOException {
        QueueStore settings = new QueueStore(context);
        if (settings.origin().isEmpty()) throw new IOException("Connect this device to Chest.");
        return new PinnedFiles(context, settings.origin(), settings.token());
    }

    private File marker(String name) { return new File(folder, name); }

    boolean revoked() { return marker("revoked").exists(); }

    boolean needsCheck() { return folder.isDirectory() && !marker("wipe-confirmed").exists(); }

    private void ensureFolder() throws IOException {
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("Chest couldn’t create the offline cache.");
    }

    void wipe() throws IOException, GeneralSecurityException {
        synchronized (LOCK) {
            ensureFolder();
            marker("revoked").createNewFile();
            keys().deleteEntry(alias);
            File[] entries = folder.listFiles();
            if (entries == null) throw new IOException("Chest couldn’t read the offline cache.");
            for (File file : entries) {
                if (file.getName().contains(".pin") && !file.delete()) {
                    throw new IOException("Chest couldn’t remove an offline file.");
                }
            }
        }
    }

    void confirmWipe() throws IOException { marker("wipe-confirmed").createNewFile(); }

    private File pinFile(String id) throws IOException {
        if (!id.matches(ID)) throw new IOException("Invalid file.");
        return marker(id + ".pin");
    }

    private static KeyStore keys() throws GeneralSecurityException, IOException {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return keys;
    }

    private SecretKey key(boolean create) throws GeneralSecurityException, IOException {
        SecretKey key = (SecretKey) keys().getKey(alias, null);
        if (key != null || !create) return key;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setUnlockedDeviceRequired(true).build());
        return generator.generateKey();
    }

    void demandUnlocked() throws IOException {
        KeyguardManager lock = context.getSystemService(KeyguardManager.class);
        if (!lock.isDeviceSecure()) throw new IOException("Set a screen lock in Android settings to use offline files.");
        if (lock.isDeviceLocked()) throw new IOException("Unlock your phone to open offline files.");
        if (revoked()) throw new IOException("This device was revoked. Its offline files are unavailable.");
    }

    private int boot() {
        return Settings.Global.getInt(context.getContentResolver(), Settings.Global.BOOT_COUNT, -1);
    }

    boolean expired(Pin pin) {
        return boot() != pin.boot() || SystemClock.elapsedRealtime() >= pin.elapsedDeadline()
                || System.currentTimeMillis() >= pin.wallDeadline();
    }

    void demandReadable(Pin pin) throws IOException {
        demandUnlocked();
        if (expired(pin)) throw new IOException("Offline access expired. Connect to Chest and pin the file again.");
        if (!pinFile(pin.item()).isFile()) throw new IOException("This file is no longer pinned.");
    }

    private static void encrypt(DataOutputStream output, SecretKey key, byte[] aad, byte[] bytes)
            throws IOException, GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        cipher.updateAAD(aad);
        output.write(cipher.getIV());
        output.write(cipher.doFinal(bytes));
    }

    private static byte[] decrypt(DataInputStream input, SecretKey key, byte[] aad, int size)
            throws IOException, GeneralSecurityException {
        byte[] iv = new byte[12];
        input.readFully(iv);
        byte[] bytes = new byte[size + 16];
        input.readFully(bytes);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
        cipher.updateAAD(aad);
        return cipher.doFinal(bytes);
    }

    void save(ChestConnection.OfflineFile file, ChestConnection.Download download)
            throws IOException, GeneralSecurityException, JSONException {
        synchronized (LOCK) {
            demandUnlocked();
            int boot = boot();
            long remaining = download.elapsedDeadline() - SystemClock.elapsedRealtime();
            if (boot < 0 || remaining <= 0) throw new IOException("The offline grant is no longer valid.");
            byte[] contents = download.bytes();
            byte[] metadata = new JSONObject().put("item", file.item()).put("handle", UUID.randomUUID())
                    .put("version", file.version()).put("name", file.name())
                    .put("mediaType", download.mediaType()).put("size", contents.length)
                    .put("expiresAt", download.expiresAt()).put("wallDeadline", download.wallDeadline())
                    .put("elapsedDeadline", download.elapsedDeadline()).put("boot", boot)
                    .toString().getBytes(StandardCharsets.UTF_8);
            if (metadata.length > MAX_METADATA) throw new IOException("Chest returned too much file metadata.");
            ensureFolder();
            SecretKey key = key(true);
            AtomicFile atom = new AtomicFile(pinFile(file.item()));
            FileOutputStream stream = atom.startWrite();
            try {
                DataOutputStream output = new DataOutputStream(stream);
                output.writeInt(metadata.length);
                encrypt(output, key, file.item().getBytes(StandardCharsets.UTF_8), metadata);
                encrypt(output, key, metadata, contents);
                atom.finishWrite(stream);
            } catch (IOException | GeneralSecurityException failure) {
                atom.failWrite(stream);
                throw failure;
            } finally {
                Arrays.fill(contents, (byte) 0);
            }
        }
    }

    private record Entry(Pin pin, byte[] contents) {}

    private Entry read(String id, String handle, boolean readContents)
            throws IOException, GeneralSecurityException, JSONException {
        synchronized (LOCK) {
            demandUnlocked();
            SecretKey key = key(false);
            if (key == null) throw new IOException("This file is no longer pinned.");
            try (DataInputStream input = new DataInputStream(new AtomicFile(pinFile(id)).openRead())) {
                int length = input.readInt();
                if (length < 1 || length > MAX_METADATA) throw new IOException("Invalid offline file.");
                byte[] metadata = decrypt(input, key, id.getBytes(StandardCharsets.UTF_8), length);
                JSONObject data = new JSONObject(new String(metadata, StandardCharsets.UTF_8));
                Pin pin = new Pin(id, data.getString("handle"), data.getString("version"),
                        data.getString("name"), data.getString("mediaType"),
                        data.getInt("size"), data.getLong("expiresAt"), data.getLong("wallDeadline"),
                        data.getLong("elapsedDeadline"), data.getInt("boot"));
                if (!id.equals(data.getString("item")) || pin.size() < 0 || pin.size() > MAX_BYTES
                        || handle != null && !handle.equals(pin.handle())) throw new IOException("Invalid offline file.");
                if (!readContents) return new Entry(pin, null);
                demandReadable(pin);
                return new Entry(pin, decrypt(input, key, metadata, pin.size()));
            }
        }
    }

    List<Pin> list() throws IOException {
        synchronized (LOCK) {
            List<Pin> pins = new ArrayList<>();
            if (revoked() || !folder.isDirectory()) return pins;
            demandUnlocked();
            File[] files = folder.listFiles((dir, name) -> name.endsWith(".pin"));
            if (files == null) throw new IOException("Chest couldn’t read the offline cache.");
            for (File file : files) {
                String id = file.getName().replaceFirst("\\.pin$", "");
                try {
                    pins.add(read(id, null, false).pin());
                } catch (GeneralSecurityException | JSONException | IOException ignored) {
                    // A missing key or damaged entry cannot be opened. Connecting and pinning again replaces it.
                }
            }
            pins.sort(Comparator.comparing(Pin::name, String.CASE_INSENSITIVE_ORDER));
            return pins;
        }
    }

    Pin info(String id, String handle) throws IOException, GeneralSecurityException, JSONException {
        Pin pin = read(id, handle, false).pin();
        demandReadable(pin);
        return pin;
    }

    byte[] open(Pin pin) throws IOException, GeneralSecurityException, JSONException {
        return read(pin.item(), pin.handle(), true).contents();
    }

    void remove(Pin pin) throws IOException {
        synchronized (LOCK) {
            File file = pinFile(pin.item());
            new AtomicFile(file).delete();
            if (file.exists()) throw new IOException("Chest couldn’t remove this offline file.");
        }
    }
}
