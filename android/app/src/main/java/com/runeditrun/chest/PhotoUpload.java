package com.runeditrun.chest;

import android.content.Context;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.TimeUnit;

public final class PhotoUpload extends Worker {
    private static final long MAX_SIZE = 4L * 1024 * 1024 * 1024;
    private final QueueStore store;

    public PhotoUpload(@NonNull Context context, @NonNull WorkerParameters parameters) {
        super(context, parameters);
        store = new QueueStore(context);
    }

    static void schedule(Context context, QueueStore.Photo photo, boolean manualRetry) {
        Constraints.Builder constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED);
        if (photo.wifiOnly()) {
            constraints.setRequiredNetworkRequest(new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), NetworkType.CONNECTED);
        }
        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(PhotoUpload.class)
                .setInputData(new Data.Builder().putString("id", photo.id()).build())
                .setConstraints(constraints.build())
                .setBackoffCriteria(BackoffPolicy.LINEAR, 10, TimeUnit.SECONDS)
                .build();
        WorkManager.getInstance(context).enqueueUniqueWork("photo-" + photo.id(),
                manualRetry ? ExistingWorkPolicy.APPEND_OR_REPLACE : ExistingWorkPolicy.KEEP, request);
    }

    @NonNull @Override public Result doWork() {
        try {
            QueueStore.Photo photo = store.get(getInputData().getString("id"));
            if (photo == null || !photo.needsWork()) return Result.success();
            return process(photo);
        } catch (IOException | JSONException failure) {
            return Result.retry();
        }
    }

    private Result process(QueueStore.Photo photo) throws IOException, JSONException {
        Context context = getApplicationContext();
        if (ChestConnection.network(context, photo.wifiOnly()) == null) return waitForNetwork(photo);

        String token;
        try {
            token = store.token();
        } catch (IOException | GeneralSecurityException failure) {
            return error(photo, "This device’s key couldn’t be opened. Check Sync devices in Chest.");
        }
        File original = store.snapshot(photo);
        // A receipt may already exist after an interrupted completion, even if the local photo is unavailable.
        if (!photo.data.has("checksum")) {
            try {
                snapshot(photo, original);
            } catch (SecurityException | IOException failure) {
                if (isStopped()) return Result.retry();
                return error(photo, "Couldn’t save the selected photo. Check free space and choose it again.");
            } catch (GeneralSecurityException failure) {
                return error(photo, "Couldn’t check the selected photo.");
            }
        }
        ChestConnection connection = new ChestConnection(context, store.origin(), token, photo.wifiOnly());
        try {
            update(photo, "uploading", null);
            JSONObject session = connection.json("/uploads", new JSONObject()
                    .put("queueId", photo.id()).put("name", photo.name()).put("size", photo.size())
                    .put("checksum", photo.data.getString("checksum")).put("space", photo.data.getString("space"))
                    .put("parent", photo.data.get("parent")));
            if (session.getString("state").equals("complete")) return complete(photo, original);

            int partSize = session.getInt("partSize");
            if (partSize <= 0 || partSize > 16 * 1024 * 1024) {
                return error(photo, "Chest returned an unsupported upload part size.");
            }
            String path = "/uploads/" + session.getString("id");
            Set<Integer> receivedParts = new HashSet<>();
            JSONArray parts = session.getJSONArray("parts");
            for (int i = 0; i < parts.length(); i++) receivedParts.add(parts.getInt(i));
            progress(photo, session);
            int partCount = (int) ((photo.size() + partSize - 1) / partSize);
            if (receivedParts.size() < partCount) {
                if (!original.isFile()) return error(photo, "The saved photo is missing. Choose it again.");
                try (RandomAccessFile input = new RandomAccessFile(original, "r")) {
                    for (int part = 1; part <= partCount; part++) {
                        if (receivedParts.contains(part)) continue;
                        checkRunning();
                        long start = (long) (part - 1) * partSize;
                        int length = (int) Math.min(partSize, photo.size() - start);
                        input.seek(start);
                        JSONObject updated = connection.request("PUT", path + "/parts/" + part,
                                "application/octet-stream", length, output -> {
                                    byte[] buffer = new byte[64 * 1024];
                                    int remaining = length;
                                    while (remaining > 0) {
                                        checkRunning();
                                        int count = Math.min(remaining, buffer.length);
                                        input.readFully(buffer, 0, count);
                                        output.write(buffer, 0, count);
                                        remaining -= count;
                                    }
                                });
                        progress(photo, updated);
                    }
                }
            }
            checkRunning();
            JSONObject result = connection.json(path + "/complete", new JSONObject());
            if (!result.getString("state").equals("complete")) throw new IOException("Upload receipt is missing.");
            return complete(photo, original);
        } catch (ChestConnection.Waiting failure) {
            return waitForNetwork(photo);
        } catch (ChestConnection.Refused failure) {
            if (failure.status >= 500 || failure.status == 429 || failure.code.equals("upload_expired")
                    || failure.code.equals("upload_incomplete") || failure.code.equals("upload_complete")) {
                update(photo, "retry", null);
                return Result.retry();
            }
            return error(photo, failure.getMessage());
        } catch (IOException | JSONException failure) {
            if (ChestConnection.network(context, photo.wifiOnly()) == null) return waitForNetwork(photo);
            update(photo, "retry", null);
            return Result.retry();
        }
    }

    private void snapshot(QueueStore.Photo photo, File original)
            throws IOException, JSONException, GeneralSecurityException {
        File temporary = new File(original.getParentFile(), original.getName() + ".tmp");
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        long size = 0;
        try {
            Uri uri = Uri.parse(photo.data.getString("uri"));
            try (InputStream input = getApplicationContext().getContentResolver().openInputStream(uri);
                    FileOutputStream output = new FileOutputStream(temporary)) {
                if (input == null) throw new IOException("Photo source is unavailable.");
                byte[] bytes = new byte[64 * 1024];
                int count;
                while ((count = input.read(bytes)) != -1) {
                    checkRunning();
                    size += count;
                    if (size > MAX_SIZE) throw new IOException("Photo exceeds the upload limit.");
                    sha.update(bytes, 0, count);
                    output.write(bytes, 0, count);
                }
                output.getFD().sync();
            }
            if (size == 0 || !temporary.renameTo(original)) throw new IOException("Couldn't store the photo.");
            StringBuilder checksum = new StringBuilder(64);
            for (byte value : sha.digest()) {
                checksum.append(Character.forDigit((value & 0xff) >> 4, 16));
                checksum.append(Character.forDigit(value & 0xf, 16));
            }
            photo.data.put("checksum", checksum.toString()).put("size", size);
            store.forgetSource(photo);
        } finally {
            temporary.delete();
        }
    }

    private void checkRunning() throws IOException {
        if (isStopped()) throw new IOException("Upload interrupted.");
    }

    private void progress(QueueStore.Photo photo, JSONObject session) throws IOException, JSONException {
        photo.data.put("received", session.getLong("received"));
        update(photo, "uploading", null);
    }

    private Result complete(QueueStore.Photo photo, File original) throws IOException, JSONException {
        photo.data.put("received", photo.size());
        update(photo, "complete", null);
        original.delete();
        return Result.success();
    }

    private Result waitForNetwork(QueueStore.Photo photo) throws IOException, JSONException {
        update(photo, "queued", null);
        return Result.retry();
    }

    private Result error(QueueStore.Photo photo, String message) throws IOException, JSONException {
        update(photo, "error", message);
        return Result.success();
    }

    private void update(QueueStore.Photo photo, String state, String error) throws IOException, JSONException {
        photo.data.put("state", state).put("error", error);
        store.save(photo);
    }
}
