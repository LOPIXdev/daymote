# Daymote native setup

## Build artifacts

Use JDK 17, Gradle 8.13 and Android SDK platform 35. Both apps target API 35 and require API 31 or later. From the repository root, with `JAVA_HOME` and `ANDROID_HOME` configured:

```powershell
.\android\gradlew.bat -p android :mobile:assembleDebug :wear:assembleDebug
```

| Client | Application ID | Debug APK |
| --- | --- | --- |
| Android phone | `dev.lopix.daymote.mobile` | `android/mobile/build/outputs/apk/debug/mobile-debug.apk` |
| Standalone Wear OS | `dev.lopix.daymote.wear` | `android/wear/build/outputs/apk/debug/wear-debug.apk` |

The Wear APK requires watch hardware and declares `com.google.android.wearable.standalone=true`. Each app has its own app data, Keystore key and outbox. Release variants require HTTPS and disable cleartext traffic. Release signing and upgrade checks are open under DQA-006. [Runtime and isolation](runtime.md)

## Provisioning and local connectivity

For Checkpoint 2, use synthetic data in an authorized Daymote environment. Use a single private test database, media root and approved HTTPS origin reachable by the phone, watch and browser for cross-client tests. The API URL in both apps is the trusted destination ending in `/api/v1`. On the watch, use its own network with the phone relay unavailable when checking standalone delivery. A successful health request alone does not establish WorkManager eligibility.

Issue separate credentials with the local administrator against the same test database. Use the `phone` role on Android and `capture` on the watch. Issue a distinct `capture` credential for any Shortcut. Keep tokens in private stdout and enter them in each app's **Connection** screen. The phone token can create, read, edit, download and delete the owner's memories. The watch submits text and dictation and receives a minimal receipt. Its capture-only credential cannot list, read, edit, download or delete memories. Credentials can be revoked by device ID. [Administration commands and scopes](auth-contract.md#device-administration)

For a single-device debug networking check on an isolated private LAN, use a fresh shell without persistent Daymote storage overrides and run one of these commands. Replace the example address with the host's actual private IPv4. The runner issues one short-lived token to private stdout and creates disposable storage.

```powershell
.\.venv\Scripts\python.exe -m backend.run --lan-debug 192.168.1.50 --lan-provision capture
.\.venv\Scripts\python.exe -m backend.run --lan-debug 192.168.1.50 --lan-provision phone
```

Use `http://192.168.1.50:18470/api/v1` in the corresponding debug app. HTTP exposes the test credential and capture on the LAN, so use disposable credentials and synthetic captures there. The ordinary runner binds to host loopback. A physical watch's `localhost` is the watch itself. Use the shared HTTPS setup above for phone, watch and web comparisons. [Runtime configuration](runtime.md)

If delivery is blocked by expiry or revocation, enroll a fresh credential for the same role, owner database and canonical API URL, save it in **Connection** and select **Retry sync**. Selecting a different owner or API URL selects a different queue. **Forget connection** removes the saved URL and credential and keeps the scoped rows. Avoid clearing app data or changing the signing lineage while a synthetic recovery test is in progress.

## Phone capture and journal

| Flow | Entry point and review | Permission and accepted originals |
| --- | --- | --- |
| Text | Type, review and Send | No runtime permission. Exact accepted text is retained. |
| Dictation | Choose a supported speech engine and language, speak, review and Send. Accepted segments and the original transcript survive display corrections. | Microphone permission. The system provider determines language and recognition availability. |
| Photo | Open the system camera or Choose a photo, preview, optionally add a note and Send. | Private FileProvider URI for the camera. JPEG, PNG or WebP, up to 15 MiB. |
| Audio | Record and stop, or Choose an audio file. Play in review, optionally add a note and Send. | Microphone permission for recording. Mono AAC in MP4 for native recordings, stopped at five minutes or 20 MiB. Imports may be AAC, MP4, MPEG, Ogg, WAV or WebM, up to 25 MiB. |
| Video | Open the system camera or Choose a video, review, optionally add a note and Send. | Private FileProvider URI for capture. MP4 or WebM, up to 80 MiB. The camera receives 60-second and 80 MiB hints. Daymote enforces byte and format limits after return. |

The system picker or document provider supplies a narrow file grant. The phone copies the original bytes into private storage, checks the container and uses Android decoding or track inspection. No broad media or direct camera permission is needed. Format recognition and device codec playback have separate checks. Today offers day navigation, server photos, explicit audio and video playback, and confirmed server deletion. A local discard only removes the queued copy. [Client capture flows](client-contract.md#durable-media-transfer) · [Media formats](media-contract.md#formats-and-signatures)

## Wear capture and delivery

Open **Speak**, accept the recognizer's final result, review and **Send**. After canceled, unavailable or unsuccessful speech, **Type instead** uses the watch keyboard, with an inline field if the system entry activity is unavailable. Optional display corrections preserve the exact accepted speech or typed original. The delegated recognizer owns microphone access. Offline speech availability depends on the provider.

**Send** durably saves the capture in the selected watch outbox. **Delivery** shows each local **Pending** or **Blocked** copy, confirms **Retry queued** when WorkManager accepts a replacement request, and shows **Latest receipt · Synced** after a validated acknowledgement. Only the latest receipt is retained per scope. The watch has no archive, attachments, original audio recording or phone relay. Unsaved review is held in memory. [Wear capture state contract](client-contract.md#standalone-wear-capture-sp44)

## Checkpoint 2

- **Phone:** use synthetic text, speech, photo, audio, video and picker files. Verify microphone denial and re-grant, OEM camera outputs and cancellation, local review and playback, unmodified originals after sync, visible remote video frames and confirmed deletion on web. Check offline restart with a durably queued item and same-owner re-enrollment. [DQA-002, DQA-008–012](DEFERRED_QA_REGISTER.md)
- **Watch:** with the phone unavailable as a relay, check round-screen controls, speech cancellation and provider errors, text fallback, offline queued retention and direct delivery on reconnect. Revoke the test token, verify **Blocked**, then use a same-owner replacement and **Retry sync**. Check one server entry and the correct original per UUID in the owner journal. Record speech availability separately from work scheduling and HTTP delivery. [DQA-001, DQA-006, DQA-009](DEFERRED_QA_REGISTER.md)
