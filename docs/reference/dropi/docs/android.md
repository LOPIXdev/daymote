# DropI for Android and Wear OS

Open the `android/` directory as one Gradle project. `:mobile` is the Jetpack Compose phone app (`dev.lopix.dropi.mobile`). `:wear` is the Compose for Wear OS watch app (`dev.lopix.dropi.wear`). Each opens its own launcher activity. The watch declares standalone support and uses the same direct HTTP client as the phone. `:core` contains the Kotlin capture models and bearer-authenticated API client. `:native` shares Android Keystore provisioning, the SQLite outbox, and WorkManager delivery. Each installed app owns its own database, credentials, and work queue.

The phone app supports text and voice capture, connection setup, and the shared inbox. The watch opens directly to voice and text capture and has its own connection setup.

## SDK and build tools

Both apps use **minSdk 31**, **compileSdk 35**, and **targetSdk 35**. API 31 supports Android 12 on the phone and provides the on-device recognizer availability API. API 35 uses the available stable platform and meets the selected Compose dependencies' build requirements. A Galaxy Watch8 running Wear OS 6 (API 36) can install an app targeting API 35. Confirm the actual OS and runtime behavior on the watch. [Samsung Galaxy Watch8 specifications](https://news.samsung.com/global/samsung-galaxy-watch8-series-ultra-comfort-from-sleep-to-workout) · [Android guidance for Wear OS 6](https://developer.android.com/training/wearables/versions/6/setup)

The project pins Gradle 8.13, Android Gradle Plugin 8.13.2, Kotlin and its Compose compiler plugin 2.2.21, the Compose BOM, and Wear Compose in `android/gradle/libs.versions.toml`. Run Gradle with JDK 17 and install Android SDK Platform 35, Android SDK Build-Tools 35.0.0, and Android SDK Platform-Tools. [Android Gradle Plugin compatibility](https://developer.android.com/build/releases/agp-8-13-0-release-notes)

In Android Studio, use **File → Open** on `C:\lopix\dropI\android`. In **SDK Manager**, select Android API 35 and the required tools. In **Settings → Build, Execution, Deployment → Build Tools → Gradle**, select JDK 17 as the Gradle JDK. Sync the project and select the `mobile` or `wear` run configuration and a matching device.

From the repository root in PowerShell, set the process variables to installed locations. Android Studio typically places its SDK under `%LOCALAPPDATA%\Android\Sdk`. Its SDK Manager shows the exact path. Set `JAVA_HOME` to a JDK 17 directory containing `bin\java.exe`.

```powershell
$env:JAVA_HOME = Read-Host 'JDK 17 directory'
$env:ANDROID_HOME = Read-Host 'Android SDK directory'
Set-Location android
.\gradlew.bat --version
.\gradlew.bat projects :core:test :native:testDebugUnitTest :mobile:testDebugUnitTest :wear:testDebugUnitTest :mobile:assembleDebug :wear:assembleDebug
Get-ChildItem -Path mobile\build\outputs\apk,wear\build\outputs\apk -Filter '*-debug.apk' -File -Recurse |
    Select-Object -ExpandProperty FullName
```

## Install and launch with ADB

On the phone, enable Developer options and USB debugging, connect it with a data-capable USB cable, then accept its debugging prompt. On the watch, enable Developer options and **Wireless debugging**. Keep the PC and watch on the same Wi-Fi network. Use the watch's **Pair new device** menu and run `adb pair` against the pairing address. Then use `adb connect` with the connection address shown on the main Wireless debugging screen. These ports can differ. [ADB device setup](https://developer.android.com/tools/adb#connect-to-a-device-over-wi-fi) · [Wear OS wireless debugging](https://developer.android.com/training/wearables/get-started/debugging)

Run from `android/` after a successful build. Use SDK Platform-Tools' `adb.exe` or the existing standalone `C:\lopix\android-tools\platform-tools\adb.exe`. Enter the exact serial from `adb devices -l` for each target.

```powershell
$adb = Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe'
# For a watch paired over Wi-Fi, run these when establishing the connection.
& $adb pair (Read-Host 'Watch pairing IP:port')
& $adb connect (Read-Host 'Watch debugging IP:port')
& $adb devices -l

$phone = Read-Host 'Phone serial'
$watch = Read-Host 'Watch serial'
$mobileApk = Get-ChildItem mobile\build\outputs\apk\debug -Filter '*.apk' -File
$wearApk = Get-ChildItem wear\build\outputs\apk\debug -Filter '*.apk' -File
& $adb -s $phone install -r $mobileApk.FullName
& $adb -s $phone shell am start -n dev.lopix.dropi.mobile/.MainActivity
& $adb -s $watch install -r $wearApk.FullName
& $adb -s $watch shell am start -n dev.lopix.dropi.wear/.MainActivity
```

## Phone capture checks

1. Open **Connection** and enter your server's HTTPS URL ending in `/api/v1` and its provisioned device token. Save the connection, then open **Inbox** to verify access. From **Capture**, save a short typed drop and check for **Synced**. Open it in **Inbox**, edit the display text, copy it, and check the unchanged original. Confirm the same drop in the web inbox, then delete the disposable test drop.
2. From an empty capture editor, choose **English (US)** or **Turkish** under **Speech language**. Tap **Speak**, allow microphone access, and say a disposable phrase. Note whether partial text appears and when the recognizer stops. Try both languages and reopen DropI to check that the choice persists.
3. After the first final transcript arrives, correct **Display text**, then tap **Continue speaking** and say another disposable phrase. Check that the new final text appears after your edits and **First transcript** still shows the first result. Cancel another round and check that the reviewed draft is still editable with the keyboard. Save once and verify one voice drop in the Inbox with the original transcript and capture time. Try denying microphone access from a fresh attempt and verify that typing remains available.
4. For the offline speech check, turn on airplane mode, turn off Wi-Fi and Bluetooth, and try a fresh phrase. Only a usable final transcript establishes offline recognition for that device, language, and provider.

The phone prefers Android's on-device recognizer when it reports availability. It uses the system recognizer when the device has no on-device service and offers **Use system speech** after some on-device failures. The system recognizer may use a network service. **System default** leaves the recognition language to Android. **English (US)** and **Turkish** request `en-US` and `tr-TR`, respectively. The recognizer may ignore the request or lack support for the language. It controls when an utterance ends and whether partial text is available. Use **Continue speaking** if it ends before the thought is finished. [Android speech recognizer reference](https://developer.android.com/reference/android/speech/SpeechRecognizer) · [Recognition request options](https://developer.android.com/reference/android/speech/RecognizerIntent#EXTRA_LANGUAGE)

The phone Inbox shows pending local drops alongside the server list. Pending drops can be copied or explicitly discarded. Synced entries are fetched from the API and available for online editing and deletion.

## Galaxy Watch8 capture checks

1. Install the watch APK over wireless ADB and launch **DropI for Wear OS**. Scroll to **Connection**. Enter the HTTPS API URL ending in `/api/v1` and the case-sensitive device token in the masked field. Use the keyboard's **Done** action to commit each field, then tap **Save connection**. Enter the token privately on the watch, using the keyboard's symbols and uppercase keys as needed. The watch encrypts the saved token with its Android Keystore key.
2. With the watch on its own Wi-Fi or supported cellular network, turn off Bluetooth and leave the DropI phone app closed. Tap **Speak** and say a disposable phrase. Inspect the final transcript, use **Edit text** to make a small correction, and tap **Save**. Check for **Synced** and verify `wear` and `voice` in the shared Inbox along with both versions of the text. Try **Type** with the watch keyboard. Cancel one attempt and check that it produces no drop. Check that the buttons and longer transcripts stay usable when scrolled on the round screen. [Wear OS standalone networking](https://developer.android.com/training/wearables/data/network-communication)
3. Run the airplane-mode check below with the phone's Bluetooth off and its DropI app closed. For speech, try **Speak** with the radios off and count only a usable final transcript as success. Return to **Type** if recognition fails.
4. To assign the launcher shortcut, open Samsung **Settings → Buttons and gestures → Home button → Double press** and choose **DropI for Wear OS** if it is listed. Double-press Home to confirm the app opens. [Samsung Galaxy Watch8 button settings](https://www.samsung.com/us/support/answer/ANS10006886/)

**Speak** delegates to the installed Wear OS speech activity in the watch language. The delegated result contains final text. Microphone access is handled by the system activity. **Type** uses the Wear OS text entry activity, with the watch keyboard available directly in DropI if the activity is missing. Corrections use the watch keyboard and keep the original text. Watch8 transcription and offline speech need a physical-device check. [Wear OS voice input](https://developer.android.com/training/wearables/user-input/voice) · [Wear OS text entry](https://developer.android.com/reference/kotlin/androidx/wear/input/RemoteInputIntentHelper)

## Verify direct Watch8 sync

1. Use an authorized HTTPS deployment with a certificate the watch trusts. Close DropI on the phone, turn off Bluetooth on the watch, and connect the watch to its own Wi-Fi or cellular network. Use the deployment URL directly so ADB reverse is unnecessary. From the watch, open `https://<confirmed-host>/health` in an available watch browser or network tool with normal TLS validation. Expect HTTP 200 and `{"status":"ok"}`. If the watch has no suitable tool, record the independent health check as unverified.
2. On the watch, save the same origin followed by `/api/v1` in **Connection** with the disposable device token. Use **Done** on each keyboard field and wait for **Connection saved**. Save one uniquely identifiable synthetic drop and note the time. If it stays pending, tap **Retry sync** once. **Retry queued** means WorkManager accepted the scheduling request. **Synced** requires an accepted response matching the capture.
3. Correlate the test time with the authenticated `POST /api/v1/captures` response, where response metadata is available. HTTP 201 is a new create and HTTP 200 is an idempotent replay. Verify one matching item with source `wear`, its capture time, and its original and display text in the authorized shared Inbox. Record background delivery and manual retry separately. The health request is a separate connectivity check.

For an isolated LAN check before HTTPS is available, run the existing [`--lan-debug <PRIVATE_IPV4>` launcher](runtime.md#lan-debug) with a fresh disposable token. Use the PC's actual private IPv4 from `ipconfig`, the watch on the same trusted Wi-Fi, and port **8000**. If Windows needs a firewall exception, restrict inbound TCP 8000 to the private profile and the test watch or local subnet, then remove the temporary rule after testing. Check `http://<pc-private-ip>:8000/health` from the watch, then save `http://<pc-private-ip>:8000/api/v1` in a debug APK. The launcher uses a disposable database and a production-style secure cookie setting, so verify the matching `wear` record through a bearer-authenticated `GET /api/v1/captures` from the PC. Report only source, timestamps, and match count. Use a separate authorized HTTPS deployment to verify the signed-in web Inbox.

From a second PowerShell window, enter the LAN origin, the synthetic text, and the disposable token privately. Expect one match when testing a single save.

```powershell
$origin = Read-Host 'LAN origin, including port 8000'
$marker = Read-Host 'Exact synthetic display text used on the watch'
$secret = Read-Host 'Disposable LAN device token' -AsSecureString
$headers = @{ Authorization = 'Bearer ' + [Net.NetworkCredential]::new('', $secret).Password }
try {
    $wearRecords = @((Invoke-RestMethod "$origin/api/v1/captures" -Headers $headers) |
        Where-Object { $_.source -eq 'wear' -and $_.text -ceq $marker })
    "Matching wear records: $($wearRecords.Count)"
    $wearRecords | Select-Object source, input_type, captured_at, received_at
} finally {
    Remove-Variable secret, headers, wearRecords, marker -ErrorAction SilentlyContinue
}
```

Debug APKs can show the sync stages with `adb -s WATCH_SERIAL logcat -d -v time -s DropISync:D`. A scheduling event without a worker start points to the OS scheduling stage. A worker start without a POST may indicate missing configuration or no eligible rows. For an attempted POST, use the HTTP status or exception class to distinguish access denial, rejection, DNS, TLS, or other transport failures. The log records only sync events and metadata. A connection save validates and stores the fields locally.

## Native airplane-mode and reconnect check

1. Save **Connection** once on each device. Setup needs the API URL and token and can be completed offline. A draft stays open until the app has a connection configuration to assign it to. Sync any in-memory drops in an S3.2 or S3.3 install before upgrading its APK.
2. Turn on airplane mode and make sure Wi-Fi, Bluetooth, and cellular data are off. Type a disposable thought and tap **Save**. Check for **Saved on device · Pending** on the phone or **Saved on watch · Pending** on the watch. Force-stop and reopen the app while still offline and confirm the pending text survives. On the watch, scroll to **View pending**.
3. Put the app in the background normally, then reconnect a usable network. On the watch, keep the phone app closed and use the watch's own Wi-Fi or cellular access. Check the web Inbox for one drop with its original time. Record whether it appeared before opening the native app. If needed, reopen it or tap **Retry sync** and record that result separately. A force-stopped app must be opened again before relying on scheduled work.

SQLite commits the original payload before the app reports **Pending** or hands work to WorkManager. A valid server acknowledgement removes the local payload and records only the last acknowledgement ID for that connection. A lost response is retried with the original UUID and payload. Transient failures use a network constraint and exponential backoff. **Retry sync** clears an authorization pause and schedules new unique work after any active drain releases its lock. The new request bypasses the previous backoff and still requires an OS-approved network. WorkManager can wait for Android to validate Wi-Fi even if the watch can open a LAN health URL. Validation, conflicting IDs, and deleted IDs stay visible without automatic resubmission. WorkManager can defer jobs under Doze, battery restrictions, or other OS scheduling limits. Opening the app reconciles unscheduled pending work. [WorkManager constraints and retry](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work)

Run the SQLite persistence tests on a connected Android device or emulator with `./gradlew.bat :native:connectedDebugAndroidTest` from `android/`.

## API and local HTTP

`CaptureApiConfig` takes a base URL ending in `/api/v1` and a token provider. On each device, **Connection** stores the token encrypted with a device-local Android Keystore key. The shared client follows the [capture API contract](api.md), including server ownership of `received_at`.

Release builds require HTTPS. For a disposable local test with a debug build, enter an `http://` API URL on a private IPv4 or loopback destination. The opt-in LAN launcher uses `http://<pc-private-ip>:8000/api/v1`. An Android emulator can reach host loopback at `10.0.2.2`. Use disposable credentials and captures for these cleartext tests.

## Recover pending drops after a connection change

1. Keep the app installed with its data. **View pending** shows rows only for the active canonical URL and token. Changing the scheme, host, port, or token selects another queue scope. Before switching, record the unresolved synthetic count for the original scope.
2. If the original disposable endpoint and token are still authorized for an isolated test, save those exact connection values again. Confirm the old rows reappear and retry them only against that original endpoint. Verify the matching server records before rotating the token. Use the new scope for new test captures.
3. Revoke an exposed token sooner if that endpoint could be reached by others. If the endpoint or token is retired, the old rows stay on the device under their original scope. To review them, re-enter the original values locally with the watch offline, then inspect **View pending** before restoring the current connection. Leave unresolved rows stored until an explicit recovery or discard decision. Generate fresh credentials for production.
