# Web capture and verification

The first keystroke starts the capture clock and allocates its UUID. Save drop (or Ctrl/⌘ + Enter) accepts the exact input after the IndexedDB transaction commits. A keyboard that offers dictation can enter text into the same field. The API receives this as web text.

The queue keeps the original create payload and matches the response ID, capture time, source, input type and raw text before removing it. A successful retry can return edited display text. Conflicting or rejected creates remain available to copy and explicitly discard. The app retries temporary failures while open and retries on startup, reconnect, return to the app and **Retry sync**.

Pending rows belong to the browser origin and a fingerprint of the authenticated owner credential. The CSRF token and local session marker live in tab session storage. Logout locks the workspace and preserves queued rows. Reuse the same credential to recover them. Sync pending drops before rotating credentials. Use a trusted browser profile. Clearing site storage, browser eviction and private browsing can remove local data.

Only the production build installs the versioned service worker. It keeps an allowlist of public shell files. Synced records are fetched with the session cookie and remain in memory. **Online** reports browser connectivity. **Synced** means the server returned a record. A previously signed-in tab can reopen offline within its session lifetime. Opening a fresh tab or renewing an expired session requires an online login.

## Local checklist

1. Start the backend and the production preview using the [Windows commands](../README.md#test-the-installable-build). Sign in at `http://127.0.0.1:4173/`. Open **Installation & offline capture** and wait for the offline shell to be ready.
2. Save two disposable thoughts. Check focus returns to the editor. In **Inbox**, edit one, expand **Original text**, copy it and paste into a scratch field. Cancel a deletion, then confirm it. Dates use Europe/Istanbul. Adjacent drops stay together at exactly ten minutes.
3. With the tab open, select **Offline** in browser DevTools’ Network panel. Save another drop. Verify **Pending**, then reload the same tab offline. Reconnect and check it becomes **Synced** once. Reload online and check the count. Offline server edit and delete actions are disabled.
4. In DevTools’ Application panel inspect Cache Storage. The DropI cache should contain only HTML, hashed scripts/styles, the manifest and icons. Verify at 390 px and desktop width with keyboard focus visible.

## HTTPS and device checks

Public deployment is on hold. Once an authorized host serves the production build and API on one HTTPS origin, configure the exact origin and secure cookie as described in the [runtime guide](runtime.md#deployment-checklist).

1. Visit the HTTPS origin in a regular browser profile. Verify `/health`, sign in, save a disposable drop and check another signed-in device sees it.
2. On Android Chrome, use the browser’s install action when offered. After shell readiness, enable airplane mode, capture a drop, background and foreground the app, then reconnect. Verify one server record with its original capture time and delete the disposable drop.

Trusted loopback HTTP supports local worker testing. Plain LAN-IP HTTP is a limited visual/debug path. The local API accepts browser origins on loopback in insecure mode. Use HTTPS for authenticated phone and installation checks.

## iPhone Safari and Home Screen

Run on the physical iPhone during final device testing with the authorized HTTPS origin. Record the iOS version.

1. In Safari, open the DropI origin and sign in with the owner credential. In portrait and landscape check that the notch and Home indicator leave controls visible and the page has no horizontal overflow. Tap **Your thought**, type a disposable thought, and reach **Save drop** with the software keyboard open. Check the thought appears as **Synced**.
2. In **Inbox**, tap **Edit** and check that the software keyboard opens. Change the display text, expand **Original text**, then copy the edited text and paste it into a scratch field. Check **Copy inbox** as well. Cancel one deletion, then confirm deletion of the disposable record.
3. In Safari, open **Share → Add to Home Screen**, enable **Open as Web App** if offered, and tap **Add**. Check the DropI label and icon, then launch it and verify the standalone view. Sign in online in the installed app to establish its session and IndexedDB queue. [Apple’s iPhone instructions](https://support.apple.com/guide/iphone/iphea86e5236/ios)
4. Open **Installation & offline capture** and wait for shell readiness. Enable airplane mode with Wi-Fi off, save another disposable thought and check **Pending**. Background and foreground the app, then reconnect with DropI open. Verify one **Synced** record with the original capture time. If iOS ended the session, sign in online with the same owner credential to resume delivery. Safari and the installed web app can have separate storage. Check the pending state in the surface where you captured.

For quick capture outside the Inbox, see [DropI Text and DropI Voice](../shortcuts/README.md).
