package com.runeditrun.chest;

import android.content.Context;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;

import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONException;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.concurrent.TimeUnit;

public final class OfflineCacheCheck extends Worker {
    private static final Constraints CONNECTED = new Constraints.Builder()
            .setRequiredNetworkRequest(new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), NetworkType.CONNECTED)
            .build();

    public OfflineCacheCheck(Context context, WorkerParameters parameters) { super(context, parameters); }

    static void schedule(Context context) {
        WorkManager manager = WorkManager.getInstance(context);
        manager.enqueueUniqueWork("offline-cache-reconnect", ExistingWorkPolicy.KEEP,
                new OneTimeWorkRequest.Builder(OfflineCacheCheck.class).setConstraints(CONNECTED)
                        .setBackoffCriteria(BackoffPolicy.LINEAR, 10, TimeUnit.SECONDS).build());
        manager.enqueueUniquePeriodicWork("offline-cache-check", ExistingPeriodicWorkPolicy.KEEP,
                new PeriodicWorkRequest.Builder(OfflineCacheCheck.class, 15, TimeUnit.MINUTES)
                        .setConstraints(CONNECTED).build());
    }

    static void refresh(ChestConnection connection, PinnedFiles cache)
            throws IOException, JSONException, GeneralSecurityException {
        try {
            connection.request("GET", "/offline", null, 0, null);
        } catch (ChestConnection.Refused failure) {
            if (failure.status != 401 || !failure.code.equals("authentication_required")) throw failure;
            cache.wipe();
            connection.request("POST", "/offline/wipe", null, 0, null);
            cache.confirmWipe();
        }
    }

    @Override public Result doWork() {
        Context context = getApplicationContext();
        QueueStore settings = new QueueStore(context);
        if (settings.origin().isEmpty()) return Result.success();
        try {
            String token = settings.token();
            PinnedFiles cache = new PinnedFiles(context, settings.origin(), token);
            if (cache.needsCheck()) refresh(new ChestConnection(context, settings.origin(), token, false), cache);
            return Result.success();
        } catch (ChestConnection.Refused failure) {
            // The server may have removed the credential entirely. Local deletion still stands.
            return failure.status < 500 ? Result.success() : Result.retry();
        } catch (IOException | JSONException | GeneralSecurityException failure) {
            return Result.retry();
        }
    }
}
