package com.runeditrun.chest;

import android.app.Application;
import android.net.ConnectivityManager;
import android.net.Network;

public final class ChestApplication extends Application {
    @Override public void onCreate() {
        super.onCreate();
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) {
                if (!new QueueStore(ChestApplication.this).origin().isEmpty()) {
                    OfflineCacheCheck.schedule(ChestApplication.this);
                }
            }
        });
    }
}
