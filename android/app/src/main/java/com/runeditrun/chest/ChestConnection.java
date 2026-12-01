package com.runeditrun.chest;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

final class ChestConnection {
    private final Context context;
    private final String origin;
    private final String token;
    private final boolean wifiOnly;

    record Destination(String space, Object parent, String label) {
        @Override public String toString() { return label; }
    }

    static final class Waiting extends IOException {
        Waiting() { super("Waiting for a connection."); }
    }

    static final class Refused extends IOException {
        final int status;
        final String code;

        Refused(int status, JSONObject body) {
            super(message(status, body));
            this.status = status;
            code = body.optString("error");
        }

        private static String message(int status, JSONObject body) {
            return switch (body.optString("error")) {
                case "storage_limit_exceeded" -> body.optString("message", "The storage limit was reached.");
                case "authentication_required" -> "This device’s key is no longer accepted. Check Sync devices in Chest.";
                case "name_taken" -> "A file with this name already exists at the destination.";
                case "contribute_refused", "access_required", "not_found" -> "You can’t upload to this destination. Check your access in Chest.";
                case "activity_device_paused", "suspect_upload_held" -> "This upload is held. Check Upload protection in Chest.";
                case "checksum_mismatch", "size_mismatch" -> "The photo didn’t match the original. Choose it again.";
                default -> "Chest couldn’t accept this upload (HTTP " + status + ").";
            };
        }
    }

    ChestConnection(Context context, String origin, String token, boolean wifiOnly) {
        this.context = context;
        this.origin = origin;
        this.token = token;
        this.wifiOnly = wifiOnly;
    }

    static String origin(Context context, String value) {
        URI parsed = URI.create(value.trim());
        String host = parsed.getHost();
        boolean debug = (context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        boolean local = debug && ("10.0.2.2".equals(host) || "127.0.0.1".equals(host));
        if (!("https".equalsIgnoreCase(parsed.getScheme()) || local && "http".equalsIgnoreCase(parsed.getScheme()))
                || host == null || parsed.getUserInfo() != null || parsed.getQuery() != null || parsed.getFragment() != null
                || !(parsed.getPath().isEmpty() || parsed.getPath().equals("/"))) {
            throw new IllegalArgumentException("Enter your Chest HTTPS address without a page path.");
        }
        return parsed.getScheme().toLowerCase(java.util.Locale.ROOT) + "://" + parsed.getRawAuthority();
    }

    static Network network(Context context, boolean wifiOnly) {
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        Network network = manager.getActiveNetwork();
        NetworkCapabilities capabilities = network == null ? null : manager.getNetworkCapabilities(network);
        if (capabilities == null || !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                || wifiOnly && !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return null;
        return network;
    }

    List<Destination> destinations() throws IOException, JSONException {
        List<Destination> result = new ArrayList<>();
        String cursor = "";
        do {
            JSONObject page = request("GET", "/upload-destinations?after=" + URLEncoder.encode(cursor, "UTF-8"), null, 0, null);
            JSONArray destinations = page.getJSONArray("destinations");
            for (int i = 0; i < destinations.length(); i++) {
                JSONObject destination = destinations.getJSONObject(i);
                result.add(new Destination(destination.getString("space"), destination.get("parent"), destination.getString("label")));
            }
            cursor = page.isNull("next") ? "" : page.getString("next");
        } while (!cursor.isEmpty());
        result.sort(java.util.Comparator.comparing(Destination::label, String.CASE_INSENSITIVE_ORDER));
        return result;
    }

    JSONObject json(String path, JSONObject body) throws IOException, JSONException {
        byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
        return request("POST", path, "application/json", bytes.length, output -> output.write(bytes));
    }

    interface Body { void write(OutputStream output) throws IOException; }

    JSONObject request(String method, String path, String contentType, int length, Body body)
            throws IOException, JSONException {
        // Each part has a fresh network check and a socket bound to the chosen transport.
        Network network = network(context, wifiOnly);
        if (network == null) throw new Waiting();
        URL url = new URL(origin + "/api/chest/sync" + path);
        HttpURLConnection connection = (HttpURLConnection) network.openConnection(url);
        try {
            connection.setRequestMethod(method);
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(15_000);
            connection.setReadTimeout(20_000);
            connection.setRequestProperty("Authorization", "Bearer " + token);
            connection.setRequestProperty("Accept", "application/json");
            if (body != null) {
                connection.setRequestProperty("Content-Type", contentType);
                connection.setFixedLengthStreamingMode(length);
                connection.setDoOutput(true);
                try (OutputStream output = connection.getOutputStream()) { body.write(output); }
            }
            int status = connection.getResponseCode();
            if (status >= 300 && status < 400) throw new Refused(status, new JSONObject());
            boolean ok = status >= 200 && status < 300;
            try (InputStream input = ok ? connection.getInputStream() : connection.getErrorStream()) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                if (input != null) {
                    byte[] buffer = new byte[8192];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        if (bytes.size() + count > 512 * 1024) throw new IOException("Chest returned too much data.");
                        bytes.write(buffer, 0, count);
                    }
                }
                String text = new String(bytes.toByteArray(), StandardCharsets.UTF_8);
                if (ok) return new JSONObject(text);
                JSONObject error;
                try { error = new JSONObject(text); } catch (JSONException ignored) { error = new JSONObject(); }
                throw new Refused(status, error);
            }
        } finally {
            connection.disconnect();
        }
    }
}
