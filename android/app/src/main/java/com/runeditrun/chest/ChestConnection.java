package com.runeditrun.chest;

import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.Map;

final class ChestConnection {
    static final long MAX_SAVE_BYTES = 8_000_000;
    private static final String SYNC = "/api/chest/sync";
    final String id;
    final String origin;
    private final String token;

    ChestConnection(String id, String address, String token) {
        URI url = URI.create(address.trim());
        boolean https = "https".equalsIgnoreCase(url.getScheme());
        boolean localDebug = BuildConfig.DEBUG && "http".equals(url.getScheme())
                && "127.0.0.1".equals(url.getHost());
        if ((!https && !localDebug) || url.getHost() == null || url.getUserInfo() != null
                || url.getRawQuery() != null || url.getRawFragment() != null
                || !url.getRawPath().matches("/?") || url.getPort() > 65535) {
            throw new IllegalArgumentException("Enter the address of your Chest installation.");
        }
        if (!token.matches("chest_dev_[A-Za-z0-9_-]{43}")) {
            throw new IllegalArgumentException("Enter an Android key from Chest’s Sync devices page.");
        }
        this.id = id;
        this.origin = url.getScheme() + "://" + url.getRawAuthority();
        this.token = token;
    }

    static final class Refused extends IOException {
        final int status;

        Refused(int status) {
            super(status == 401 || status == 403 || status == 404
                    ? "Chest no longer allows access. Check your share or device key."
                    : status == 423 ? "Chest paused or held this request. Check Upload protection and Sync devices."
                    : status == 409 ? "The file changed during the save. Open it again to check the latest version."
                    : "Chest refused the request (HTTP " + status + ").");
            this.status = status;
        }

        boolean accessDenied() {
            return status == 401 || status == 403 || status == 404 || status == 423;
        }
    }

    record Version(String id, long size, String mime, String checksum) {}
    record Item(String id, String space, String parent, String name, boolean folder,
                boolean download, boolean write, long modified, Version version) {}
    record Tree(Map<String, String> spaces, Map<String, Item> items) {}
    record Saved(String current, boolean conflict, boolean inReview) {}

    void check() throws IOException {
        json("/tree?limit=1");
    }

    Tree tree() throws IOException {
        Map<String, String> spaces = new LinkedHashMap<>();
        Map<String, Item> items = new LinkedHashMap<>();
        String path = "/tree";
        String after = "";
        try {
            while (true) {
                JSONObject page = json(path);
                JSONArray spaceRows = page.getJSONArray("spaces"), itemRows = page.getJSONArray("items");
                for (int n = 0; n < spaceRows.length(); n++) {
                    JSONObject space = spaceRows.getJSONObject(n);
                    spaces.put(space.getString("id"), space.getString("name"));
                }
                for (int n = 0; n < itemRows.length(); n++) {
                    Item item = item(itemRows.getJSONObject(n));
                    items.put(item.id(), item);
                }
                if (page.isNull("next")) return new Tree(spaces, items);
                String next = page.getString("next");
                if (next.compareTo(after) <= 0) throw new IOException("Invalid Chest tree continuation.");
                after = next;
                path = "/tree?cursor=" + page.getLong("cursor") + "&after=" + Uri.encode(after);
            }
        } catch (JSONException | DateTimeParseException e) {
            throw new IOException("Invalid Chest tree response.");
        }
    }

    Item document(String id) throws IOException {
        try {
            Item item = item(json("/items/" + Uri.encode(id)));
            if (!item.id().equals(id)) throw new IOException("Wrong document returned by Chest.");
            return item;
        } catch (JSONException | DateTimeParseException e) {
            throw new IOException("Invalid Chest document response.");
        }
    }

    private static Item item(JSONObject row) throws JSONException {
        JSONObject version = row.optJSONObject("version");
        return new Item(row.getString("id"), row.getString("space"),
                row.isNull("parent") ? null : row.getString("parent"), row.getString("name"),
                "folder".equals(row.getString("type")), row.getBoolean("download"), row.getBoolean("write"),
                Instant.parse(row.getString("updatedAt")).toEpochMilli(),
                version == null ? null : new Version(version.getString("id"), version.getLong("size"),
                        version.getString("mediaType"), version.getString("checksum")));
    }

    void download(Item item, RandomAccessFile file, android.os.CancellationSignal cancellation) throws IOException {
        Version version = item.version();
        HttpURLConnection request = request("/items/" + Uri.encode(item.id())
                + "/content?version=" + Uri.encode(version.id()));
        try {
            ensureSuccess(request);
            try (InputStream input = request.getInputStream()) {
                MessageDigest digest = sha256();
                byte[] buffer = new byte[64 * 1024];
                long received = 0;
                for (int count; (count = input.read(buffer)) != -1;) {
                    if (cancellation != null) cancellation.throwIfCanceled();
                    received += count;
                    if (received > version.size()) throw new IOException("Invalid Chest download size.");
                    digest.update(buffer, 0, count);
                    file.write(buffer, 0, count);
                }
                if (received != version.size() || !MessageDigest.isEqual(digest.digest(), decodeHash(version.checksum()))) {
                    throw new IOException("Chest download failed its integrity check.");
                }
            }
        } finally {
            request.disconnect();
        }
    }

    Saved save(String item, String base, RandomAccessFile file) throws IOException {
        HttpURLConnection request = request("/items/" + Uri.encode(item) + "/content");
        request.setRequestMethod("PUT");
        request.setRequestProperty("If-Match", base);
        request.setRequestProperty("Content-Type", "application/octet-stream");
        request.setFixedLengthStreamingMode(file.length());
        request.setDoOutput(true);
        try {
            try (OutputStream output = request.getOutputStream()) {
                byte[] buffer = new byte[64 * 1024];
                file.seek(0);
                for (int count; (count = file.read(buffer)) != -1;) output.write(buffer, 0, count);
            }
            JSONObject result = responseJson(request);
            if (result.getBoolean("conflict")) {
                if (result.getString("kept").isEmpty()) throw new IOException("Missing Chest conflict receipt.");
                return new Saved(base, true, false);
            }
            if (!result.getString("item").equals(item)) throw new IOException("Wrong item on Chest save receipt.");
            String version = result.getString("version"), current = result.getString("current");
            return new Saved(current, false, !version.equals(current));
        } catch (JSONException e) {
            throw new IOException("Invalid Chest save receipt.");
        } finally {
            request.disconnect();
        }
    }

    private HttpURLConnection request(String path) throws IOException {
        HttpURLConnection request = (HttpURLConnection) new URL(origin + SYNC + path).openConnection();
        request.setInstanceFollowRedirects(false);
        request.setConnectTimeout(12_000);
        request.setReadTimeout(20_000);
        request.setUseCaches(false);
        request.setRequestProperty("Authorization", "Bearer " + token);
        return request;
    }

    private JSONObject json(String path) throws IOException {
        HttpURLConnection request = request(path);
        try {
            return responseJson(request);
        } finally {
            request.disconnect();
        }
    }

    private static JSONObject responseJson(HttpURLConnection request) throws IOException {
        ensureSuccess(request);
        try (InputStream input = request.getInputStream()) {
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            for (int count; (count = input.read(buffer)) != -1;) {
                if (data.size() + count > 8_000_000) throw new IOException("Chest metadata is too large.");
                data.write(buffer, 0, count);
            }
            return new JSONObject(new String(data.toByteArray(), StandardCharsets.UTF_8));
        } catch (JSONException e) {
            throw new IOException("Invalid Chest response.");
        }
    }

    private static void ensureSuccess(HttpURLConnection request) throws IOException {
        int status = request.getResponseCode();
        if (status != 200) throw new Refused(status);
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] decodeHash(String hash) throws IOException {
        if (!hash.matches("[0-9a-f]{64}")) throw new IOException("Invalid Chest checksum.");
        byte[] bytes = new byte[32];
        for (int n = 0; n < bytes.length; n++) {
            bytes[n] = (byte) Integer.parseInt(hash.substring(2 * n, 2 * n + 2), 16);
        }
        return bytes;
    }
}
