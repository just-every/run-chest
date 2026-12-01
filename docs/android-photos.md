Build Chest for Android from a checkout of the same Chest source that your company runs. You need Java 17 or later and the Android SDK with platform 36, build tools 35.0.0 and platform-tools. With your phone connected to adb, install the local build.

```sh
cd android
./gradlew :app:installDebug
```

1. Sign into your company’s Chest in the browser. Open **Sync devices**, give your phone a name and select **Create Android device key**.
2. Open **Chest** on your phone. Enter the company’s Chest HTTPS address and the one-time key. Keep the key private. **Sync devices** lists the enrollment and lets you revoke it.
3. Select a writable destination, then choose whether new photos should **Wait for Wi-Fi**. Select **Choose photos** and pick one or more images in Android’s picker. The destination and Wi-Fi choice are saved with those photos.
4. In **Upload queue**, each photo shows the percentage Chest has received. A Wi-Fi-only photo waits when Wi-Fi is unavailable. Android schedules the queue in the background, and reopening Chest after a force-stop resumes the same entries. **Uploaded** means Chest verified and published the original. A held photo shows the storage limit or other refusal and can be retried once resolved.

For local development with a debug build on the Android emulator, use `http://10.0.2.2:<port>` with the Chest app port printed by `rer dev`. The emulator maps this address to the development computer’s loopback interface. Create the key from **Sync devices** in the desktop browser.

Give the phone enough free space for the selected originals. Chest temporarily stages them inside the app and removes each staged copy when the original is published. Each photo keeps its name. If the destination already contains that name, choose a different folder or rename the source before adding it again.

## Take files offline

Set a screen lock on the phone. In Chest, open **Offline files → Pin a file** while online and choose a file you can download. Each pin stores that version, up to 16 MB, in the encrypted app cache. Use **Open offline** to read it and **Remove pin** to free the space. Chest opens small plain-text files in the app and uses a compatible Android viewer for other formats. A viewer can keep a copy of anything it opens.

The offline grant lasts 24 hours. It survives closing or force-stopping Chest, including in airplane mode. A phone reboot, an expired grant or a lost screen lock requires you to connect and pin the file again. Chest checks download access again when you open a pin while connected. Pinning again downloads the current version with a new grant.

To revoke a phone, use **Sync devices → Revoke device** in the browser. Chest clears the phone’s cache and reports the wipe after it reconnects. **Offline cache wipe unconfirmed** means the phone has yet to report deletion. While the phone is unreachable, any pin remains subject to the original expiry.

The device API uses the same upload parts and original-byte verification as the browser. With the device bearer, call `GET /api/chest/sync/upload-destinations` (page with `after` and the returned `next`), then `POST /api/chest/sync/uploads` with `queueId` (a UUID), `space`, `parent` (a folder ID or null), `name`, `size` and the original's SHA-256 `checksum`. Repeating that request with the same device, queue ID and original returns the stored parts or completion receipt. Use the returned `partSize` and send missing, one-based parts to `PUT /api/chest/sync/uploads/{id}/parts/{n}`. Read the receipt with `GET /api/chest/sync/uploads/{id}` or finish with `POST /api/chest/sync/uploads/{id}/complete`.

## Verify the restart journey

Build the Worker and the debug app and test APK, then run the journey with a disposable Android emulator already booted. The journey clears the debug app’s data and changes the emulator’s network and display settings.

```sh
pnpm exec vite build
(cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
ANDROID_SERIAL=emulator-5554 node tests/chest/android-photo-queue.mjs
ANDROID_SERIAL=emulator-5554 node tests/chest/android-offline-pins.mjs
```

The offline journey uses a disposable rootable Android emulator (an AOSP system image) so it can advance the clock, set a temporary screen lock and inspect the encrypted cache. It tests opening original bytes after restarting Chest in airplane mode, expiry while still offline and the cache wipe on reconnect.
