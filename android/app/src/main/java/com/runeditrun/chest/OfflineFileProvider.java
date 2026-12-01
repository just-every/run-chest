package com.runeditrun.chest;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.ParcelFileDescriptor;
import android.os.ProxyFileDescriptorCallback;
import android.os.storage.StorageManager;
import android.provider.OpenableColumns;
import android.system.ErrnoException;
import android.system.OsConstants;

import org.json.JSONException;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.List;

public final class OfflineFileProvider extends ContentProvider {
    private Handler reader;

    static Uri uri(Context context, PinnedFiles.Pin pin) {
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + ".offline")
                .appendPath(pin.item()).appendPath(pin.handle()).build();
    }

    @Override public boolean onCreate() { return true; }

    private synchronized Handler reader() {
        if (reader == null) {
            HandlerThread thread = new HandlerThread("Chest offline files");
            thread.start();
            reader = new Handler(thread.getLooper());
        }
        return reader;
    }

    private static PinnedFiles.Pin pin(PinnedFiles cache, Uri uri)
            throws IOException, JSONException, GeneralSecurityException {
        List<String> path = uri.getPathSegments();
        if (path.size() != 2) throw new FileNotFoundException("Offline file unavailable.");
        return cache.info(path.get(0), path.get(1));
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("Offline files are read-only.");
        try {
            PinnedFiles cache = PinnedFiles.current(getContext());
            PinnedFiles.Pin pin = pin(cache, uri);
            byte[] contents = cache.open(pin);
            StorageManager storage = getContext().getSystemService(StorageManager.class);
            try {
                return storage.openProxyFileDescriptor(ParcelFileDescriptor.MODE_READ_ONLY,
                        new ProxyFileDescriptorCallback() {
                            private void check() throws ErrnoException {
                                try {
                                    cache.demandReadable(pin);
                                } catch (IOException failure) {
                                    throw new ErrnoException("read offline file", OsConstants.EACCES);
                                }
                            }

                            @Override public long onGetSize() throws ErrnoException {
                                check();
                                return contents.length;
                            }

                            @Override public int onRead(long offset, int size, byte[] buffer) throws ErrnoException {
                                check();
                                if (offset >= contents.length) return 0;
                                int count = Math.min(size, contents.length - (int) offset);
                                System.arraycopy(contents, (int) offset, buffer, 0, count);
                                return count;
                            }

                            @Override public void onRelease() { Arrays.fill(contents, (byte) 0); }
                        }, reader());
            } catch (IOException failure) {
                Arrays.fill(contents, (byte) 0);
                throw failure;
            }
        } catch (IOException | JSONException | GeneralSecurityException failure) {
            throw new FileNotFoundException("Offline file unavailable.");
        }
    }

    @Override public String getType(Uri uri) {
        try {
            return pin(PinnedFiles.current(getContext()), uri).mediaType();
        } catch (IOException | JSONException | GeneralSecurityException failure) {
            return null;
        }
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] arguments, String sort) {
        String[] columns = projection == null
                ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
        MatrixCursor cursor = new MatrixCursor(columns);
        try {
            PinnedFiles.Pin pin = pin(PinnedFiles.current(getContext()), uri);
            MatrixCursor.RowBuilder row = cursor.newRow();
            for (String column : columns) {
                row.add(switch (column) {
                    case OpenableColumns.DISPLAY_NAME -> pin.name();
                    case OpenableColumns.SIZE -> pin.size();
                    default -> null;
                });
            }
        } catch (IOException | JSONException | GeneralSecurityException ignored) {
            // Inaccessible pins are not described to another app.
        }
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
