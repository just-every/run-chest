package com.runeditrun.chest;

import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.ParcelFileDescriptor;
import android.os.ProxyFileDescriptorCallback;
import android.os.storage.StorageManager;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.provider.DocumentsContract.Root;
import android.provider.DocumentsProvider;
import android.system.ErrnoException;
import android.system.OsConstants;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.net.URI;
import java.nio.file.Files;
import java.util.Map;

public final class ChestDocumentsProvider extends DocumentsProvider {
    private static final String[] ROOT_COLUMNS = {
            Root.COLUMN_ROOT_ID, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_TITLE, Root.COLUMN_SUMMARY,
            Root.COLUMN_FLAGS, Root.COLUMN_ICON, Root.COLUMN_MIME_TYPES
    };
    private static final String[] DOC_COLUMNS = {
            Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
            Document.COLUMN_FLAGS, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED
    };
    private ConnectionStore store;

    @Override public boolean onCreate() {
        store = new ConnectionStore(getContext());
        return true;
    }

    @Override public Cursor queryRoots(String[] projection) {
        MatrixCursor result = cursor(projection, ROOT_COLUMNS);
        String id = store.id(), origin = store.origin();
        result.setNotificationUri(getContext().getContentResolver(),
                DocumentsContract.buildRootsUri(ConnectionStore.AUTHORITY));
        if (!id.isEmpty() && !origin.isEmpty()) {
            result.newRow().add(Root.COLUMN_ROOT_ID, id).add(Root.COLUMN_DOCUMENT_ID, id + "/root")
                    .add(Root.COLUMN_TITLE, "Chest").add(Root.COLUMN_SUMMARY, URI.create(origin).getHost())
                    .add(Root.COLUMN_FLAGS, 0).add(Root.COLUMN_ICON, R.drawable.chest)
                    .add(Root.COLUMN_MIME_TYPES, "*/*");
        }
        return result;
    }

    @Override public Cursor queryDocument(String documentId, String[] projection) throws FileNotFoundException {
        MatrixCursor result = cursor(projection, DOC_COLUMNS);
        result.setNotificationUri(getContext().getContentResolver(),
                DocumentsContract.buildDocumentUri(ConnectionStore.AUTHORITY, documentId));
        try {
            ChestConnection connection = store.current();
            DocumentId id = parse(connection, documentId);
            switch (id.kind()) {
                case "root" -> directory(result, documentId, "Chest");
                case "space" -> {
                    String name = connection.tree().spaces().get(id.key());
                    if (name == null) throw new FileNotFoundException("Space is unavailable.");
                    directory(result, documentId, name);
                }
                case "item" -> item(result, connection, connection.document(id.key()));
                default -> throw new FileNotFoundException("Document is unavailable.");
            }
            return result;
        } catch (IOException e) {
            throw new FileNotFoundException(message(e, "Chest is unavailable."));
        }
    }

    @Override public Cursor queryChildDocuments(String parentId, String[] projection, String sortOrder) {
        MatrixCursor result = cursor(projection, DOC_COLUMNS);
        try {
            ChestConnection connection = store.current();
            DocumentId id = parse(connection, parentId);
            ChestConnection.Tree tree = connection.tree();
            switch (id.kind()) {
                case "root" -> {
                    for (Map.Entry<String, String> space : tree.spaces().entrySet()) {
                        directory(result, connection.id + "/space/" + space.getKey(), space.getValue());
                    }
                }
                case "space" -> {
                    if (!tree.spaces().containsKey(id.key())) throw new FileNotFoundException("Space is unavailable.");
                    for (ChestConnection.Item item : tree.items().values()) {
                        // A direct share under a hidden folder belongs at the visible space root.
                        if (id.key().equals(item.space()) && !tree.items().containsKey(item.parent())) {
                            item(result, connection, item);
                        }
                    }
                }
                case "item" -> {
                    ChestConnection.Item parent = tree.items().get(id.key());
                    if (parent == null || !parent.folder()) throw new FileNotFoundException("Folder is unavailable.");
                    for (ChestConnection.Item item : tree.items().values()) {
                        if (id.key().equals(item.parent())) item(result, connection, item);
                    }
                }
                default -> throw new FileNotFoundException("Folder is unavailable.");
            }
        } catch (IOException e) {
            android.os.Bundle extras = new android.os.Bundle();
            extras.putString(DocumentsContract.EXTRA_ERROR, message(e, "Could not load Chest files."));
            result.setExtras(extras);
        }
        return result;
    }

    @Override public ParcelFileDescriptor openDocument(String documentId, String mode, CancellationSignal cancel)
            throws FileNotFoundException {
        int accessMode = ParcelFileDescriptor.parseMode(mode);
        boolean write = (accessMode & ParcelFileDescriptor.MODE_WRITE_ONLY) != 0;
        boolean truncate = mode.equals("w") || (accessMode & ParcelFileDescriptor.MODE_TRUNCATE) != 0;
        if ((accessMode & ParcelFileDescriptor.MODE_APPEND) != 0) {
            throw new FileNotFoundException("Append mode is unavailable for Chest files.");
        }
        try {
            ChestConnection connection = store.current();
            DocumentId id = parse(connection, documentId);
            if (!"item".equals(id.kind())) throw new FileNotFoundException("This document is a folder.");
            ChestConnection.Item item = connection.document(id.key());
            if (!readable(item) || item.folder() || write && !writable(item)) {
                throw new FileNotFoundException("This file cannot be opened in that mode.");
            }
            Context context = getContext();
            File path = File.createTempFile("document-", ".chest", context.getCacheDir());
            try {
                if (write) {
                    return openEdit(path, connection, item, accessMode, truncate, cancel);
                }
                ParcelFileDescriptor reader = ParcelFileDescriptor.open(path, ParcelFileDescriptor.MODE_READ_ONLY);
                boolean handedOff = false;
                try {
                    try (RandomAccessFile staged = new RandomAccessFile(path, "rw")) {
                        Files.delete(path.toPath());
                        connection.download(item, staged, cancel);
                    }
                    handedOff = true;
                    return reader;
                } finally {
                    if (!handedOff) reader.close();
                }
            } finally {
                Files.deleteIfExists(path.toPath());
            }
        } catch (IOException e) {
            throw new FileNotFoundException(message(e, "Could not open the Chest file."));
        }
    }

    private ParcelFileDescriptor openEdit(File path, ChestConnection connection, ChestConnection.Item item,
                                          int mode, boolean truncate, CancellationSignal cancel) throws IOException {
        RandomAccessFile staged = new RandomAccessFile(path, "rw");
        HandlerThread thread = null;
        boolean handedOff = false;
        try {
            Files.delete(path.toPath());
            if (!truncate) connection.download(item, staged, cancel);
            if (cancel != null) cancel.throwIfCanceled();
            thread = new HandlerThread("Chest document save");
            thread.start();
            Edit edit = new Edit(staged, connection, item, thread, truncate);
            // Truncation is applied to the stage above. The proxy only needs the access bits.
            int access = mode & ParcelFileDescriptor.MODE_READ_WRITE;
            ParcelFileDescriptor descriptor = getContext().getSystemService(StorageManager.class)
                    .openProxyFileDescriptor(access, edit, new Handler(thread.getLooper()));
            handedOff = true;
            return descriptor;
        } finally {
            if (!handedOff) {
                if (thread != null) thread.quitSafely();
                staged.close();
            }
        }
    }

    private final class Edit extends ProxyFileDescriptorCallback {
        private final RandomAccessFile file;
        private final ChestConnection connection;
        private final ChestConnection.Item item;
        private final HandlerThread thread;
        private String base;
        private boolean dirty;
        private ErrnoException failure;

        Edit(RandomAccessFile file, ChestConnection connection, ChestConnection.Item item, HandlerThread thread,
             boolean truncate) {
            this.file = file;
            this.connection = connection;
            this.item = item;
            this.thread = thread;
            base = item.version().id();
            dirty = truncate;
        }

        @Override public long onGetSize() throws ErrnoException {
            try {
                return file.length();
            } catch (IOException e) {
                throw new ErrnoException("size", OsConstants.EIO);
            }
        }

        @Override public int onRead(long offset, int size, byte[] data) throws ErrnoException {
            try {
                file.seek(offset);
                return Math.max(file.read(data, 0, size), 0);
            } catch (IOException e) {
                throw new ErrnoException("read", OsConstants.EIO);
            }
        }

        @Override public int onWrite(long offset, int size, byte[] data) throws ErrnoException {
            if (failure != null) throw failure;
            if (offset > ChestConnection.MAX_SAVE_BYTES - size) {
                dirty = false;
                failure = new ErrnoException("write", OsConstants.EFBIG);
                store.status(connection.id, "Save failed. Chest’s Android save limit is 8 MB.");
                throw failure;
            }
            try {
                file.seek(offset);
                file.write(data, 0, size);
                dirty = true;
                return size;
            } catch (IOException e) {
                dirty = false;
                failure = new ErrnoException("write", OsConstants.EIO);
                store.status(connection.id, "Save failed while writing the Android file.");
                throw failure;
            }
        }

        @Override public void onFsync() throws ErrnoException {
            if (failure != null) throw failure;
            if (!dirty) return;
            // After an ambiguous network failure, do not replay a PUT on close.
            dirty = false;
            try {
                if (!store.id().equals(connection.id)) throw new ChestConnection.Refused(401);
                ChestConnection.Saved saved = connection.save(item.id(), base, file);
                if (saved.conflict()) {
                    store.status(connection.id, "The file changed in Chest. Your edits were saved as a conflict copy.");
                    failure = new ErrnoException("save", OsConstants.EIO);
                    throw failure;
                }
                base = saved.current();
                store.status(connection.id, saved.inReview() ? "New version submitted for review." : "New version saved in Chest.");
                store.changed(connection.id, item.id());
            } catch (IOException e) {
                store.status(connection.id, message(e, "Save could not be confirmed. Check the file’s versions in Chest."));
                int errno = e instanceof ChestConnection.Refused refused && refused.accessDenied()
                        ? OsConstants.EACCES : OsConstants.EIO;
                failure = new ErrnoException("save", errno);
                throw failure;
            }
        }

        @Override public void onRelease() {
            try {
                onFsync();
            } catch (ErrnoException ignored) {
                // The connection screen shows failures from apps that close without calling fsync.
            } finally {
                try {
                    file.close();
                } catch (IOException ignored) {
                    // The staging file was unlinked before handing out the descriptor.
                }
                thread.quitSafely();
            }
        }
    }

    private static String message(IOException error, String fallback) {
        return error instanceof ChestConnection.Refused ? error.getMessage() : fallback;
    }

    private static boolean readable(ChestConnection.Item item) {
        return item.folder() || item.download() && item.version() != null;
    }

    private static boolean writable(ChestConnection.Item item) {
        return item.write() && item.version().size() <= ChestConnection.MAX_SAVE_BYTES;
    }

    private static void item(MatrixCursor result, ChestConnection connection, ChestConnection.Item item) {
        if (!readable(item)) return;
        String id = connection.id + "/item/" + item.id();
        if (item.folder()) {
            directory(result, id, item.name());
        } else {
            result.newRow().add(Document.COLUMN_DOCUMENT_ID, id)
                    .add(Document.COLUMN_DISPLAY_NAME, item.name())
                    .add(Document.COLUMN_MIME_TYPE, item.version().mime())
                    .add(Document.COLUMN_FLAGS, writable(item) ? Document.FLAG_SUPPORTS_WRITE : 0)
                    .add(Document.COLUMN_SIZE, item.version().size())
                    .add(Document.COLUMN_LAST_MODIFIED, item.modified());
        }
    }

    private static void directory(MatrixCursor result, String id, String name) {
        result.newRow().add(Document.COLUMN_DOCUMENT_ID, id).add(Document.COLUMN_DISPLAY_NAME, name)
                .add(Document.COLUMN_MIME_TYPE, Document.MIME_TYPE_DIR).add(Document.COLUMN_FLAGS, 0);
    }

    private record DocumentId(String kind, String key) {}

    private static DocumentId parse(ChestConnection connection, String documentId) throws FileNotFoundException {
        String[] parts = documentId.split("/", -1);
        if (parts[0].equals(connection.id)) {
            if (parts.length == 2 && parts[1].equals("root")) return new DocumentId("root", "");
            if (parts.length == 3 && !parts[2].isEmpty()) return new DocumentId(parts[1], parts[2]);
        }
        throw new FileNotFoundException("This document is unavailable for this connection.");
    }

    private static MatrixCursor cursor(String[] projection, String[] defaults) {
        return new MatrixCursor(projection == null ? defaults : projection);
    }
}
