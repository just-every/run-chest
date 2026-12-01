# Open and save Chest files on Android

Build the Chest Android app from this checkout with JDK 17 or later, Gradle 8.9
and the Android SDK (platform 35 and build tools 35.0.1). Set
`ANDROID_HOME` to the SDK directory and run from the checkout root:

```sh
gradle -p android :app:assembleDebug
adb install android/app/build/outputs/apk/debug/app-debug.apk
```

1. Sign in to your company's Chest on the web. Go to **Sync devices**, enter a device name, and choose **Create Android key**.
2. Open **Chest** on Android 10 or later. Enter your installation's HTTPS address and the one-time-displayed Android key, then tap **Connect**. Keep the key private.
3. In an editor with Android's **Open** picker, choose **Chest** from the picker’s side menu. Browse to a file and open it. If your Chest permissions and editor allow saving back to the selected file, the save creates a version attributed to your Chest account and Android device.

The app connects to one installation at a time and stores its key with the
Android Keystore. **Disconnect** removes the local connection. **Sync devices**
on the web can revoke the key, and file owners can change shares on the file.
Chest checks current permissions on every open and save.

The picker needs a network connection. Saves use the sync API's inline upload
limits, currently 8 MB per file and 500 kB for plain text. An edit based on an
outdated version may be retained as a conflict copy, and files under review
follow their approval policy. Open the Chest app to see the last save result,
including failures from editors that only close the file.

## Emulator test

Start a disposable Android emulator with the system document picker and set
`ANDROID_SERIAL` if more than one device is connected. The test clears the debug
app's settings on that emulator. From the checkout root, with the seed's
dependencies installed:

```sh
pnpm run build
gradle -p android :app:assembleDebug :picker-test:assembleDebug
node tests/chest/android-picker.mjs
```

The test uses a separate Android editor app and the real system picker against
an isolated, built Chest Worker. It checks the original bytes, stable file ID,
version attribution and the refused save after the file grant is revoked. The
debug app permits loopback HTTP for the test's `adb reverse` tunnel. Normal
connections use HTTPS.
