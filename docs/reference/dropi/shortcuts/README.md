# DropI on iPhone

Build **DropI Text** and **DropI Voice** in Apple’s Shortcuts editor using the actions below. The recipes use built-in actions and require a configured DropI HTTPS host. The checkout has no confirmed public origin or recorded iPhone OS version. Check **Settings → General → About → iOS Version** and record it when running the device checklist. [Create a shortcut](https://support.apple.com/guide/shortcuts/apd84c576f8c/ios)

## Configure the phone

1. Use the confirmed DropI HTTPS origin. In Safari, `/health` on that origin should return HTTP 200 with `{"status":"ok"}`. The full submission URL is `https://<your-dropi-host>/api/v1/captures`. Use the canonical URL that responds directly. [Runtime setup](../docs/runtime.md#deployment-checklist)
2. In Files → **Browse → On My iPhone**, tap **More → New Folder** and create **DropI Pending**. If you use more than one DropI server, make a different local folder for each server and configure a separate pair of shortcuts. Keep each folder paired with its original endpoint until its files are delivered. Pending files contain private thoughts. [Apple’s Files guide](https://support.apple.com/guide/iphone/iphab82e0798/ios)
3. Keep the separately provisioned device token in your password manager. For each send, enter it into the shortcut’s **Ask for Input** prompt in private. It is ordinary visible text in that prompt. Keep it out of the saved shortcut, queued files, screenshots and debugging actions. [API authentication](../docs/api.md#health-and-authentication)

## Build the two shortcuts

Create **DropI Text** with `+` in Shortcuts. Add the common actions below with the Text capture branch. Duplicate it, rename the duplicate **DropI Voice**, and replace its capture branch with the Voice actions. Bracketed labels denote Shortcuts variables. Use **Set Variable** to name action outputs where shown.

### Start and capture

1. **Text** → enter the full HTTPS submission URL → **Set Variable** `Capture URL`. **Match Text** against `^https://[A-Za-z0-9.-]+(?::[0-9]+)?/api/v1/captures$`. If no match, **Show Alert** with `Set the DropI HTTPS capture URL` and **Stop This Shortcut**.
2. **Choose from Menu** with `New capture` and `Retry pending`. Put the following input, UUID and save actions in `New capture`.
3. **Date** set to **Current Date** → **Format Date** with **Custom** format `yyyy-MM-dd'T'HH:mm:ssXXX` → `Captured At` (text). Check that the preview includes seconds and ends in `Z` or an offset such as `+03:00`. This is the start time of the new capture. [Apple’s Format Date guide](https://support.apple.com/guide/shortcuts/custom-date-formats-apd8d9b19184/ios)
4. Add the input actions for this shortcut.

   - **DropI Text** — **Ask for Input**, type **Text**, prompt `Your thought`. Save the result as `Raw`, then set `Display` to `Raw`. Use `text` as the input type.
   - **DropI Voice** — **Dictate Text**, select the spoken language, set **Stop Listening** to **On Tap**, and save its final result as `Raw`. Apply the blank check below before the review prompt. **Ask for Input**, type **Text**, prompt `Review your transcript`, with **Default Answer** set to `[Raw]`. Save the answer as `Display` and use `voice` as the input type. If the editor lacks **Default Answer** or fails to prefill the final text on the phone, use the text shortcut or PWA until review works. [Apple’s Ask for Input guide](https://support.apple.com/guide/shortcuts/apd68b5c9161/ios)

5. **Match Text** with `\S` on `Raw` and on `Display`, using each result only for its blank check. After each match, **If** it has no value → **Stop This Shortcut**. Use the original variables in the payload. Cancel the input or review prompt to end the run before saving. During dictation, tapping the Stop Listening button ends recording and may yield a transcript. Cancel at review to abandon it.
6. Generate a UUID locally with built-in actions.

   - **List** with sixteen text items `0` through `9`, then `a`, `b`, `c`, `d`, `e`, `f`. **Repeat** 32 times. Inside the repeat, **Get Item from List** set to **Random Item**, using that list explicitly as input. End the repeat with that action’s output.
   - **Combine Text** on **Repeat Results** using **Custom** separator left empty. **List** with four text items `8`, `9`, `a`, `b` → **Get Item from List** set to **Random Item** → `Variant`.
   - **Replace Text**, with **Regular Expression** on, using the combined text as input. Find `^(.{8})(.{4}).(.{3}).(.{3})(.{12})$` and replace with `$1-$2-4$3-[Variant]$4-$5`, inserting `Variant` as a variable. Save the result as `ID`. This gives a lowercase version 4 UUID. Validate it using **Match Text** with `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`. Stop if there is no match.

### Save the exact request before sending

7. Add a **Dictionary** with six **Text** values. Map `id` to `[ID]`, `raw_text` to `[Raw]`, `text` to `[Display]`, `captured_at` to `[Captured At]`, `source` to `ios_shortcut`, and `input_type` to the branch’s `text` or `voice`. The dictionary handles quotes, Unicode and line breaks in the text values. Here is a Voice example. For Text, use `"input_type": "text"` and the same typed thought in both text fields. [POST contract](../docs/api.md#captures)

   ```json
   {
     "id": "b9fc4fd8-bcd7-4b54-8f47-7a3e10764a5d",
     "raw_text": "Try a shorter captured flow.",
     "text": "Try a shorter capture flow.",
     "captured_at": "2026-11-28T15:20:00+03:00",
     "source": "ios_shortcut",
     "input_type": "voice"
   }
   ```

8. **Get Text from Input** with the dictionary as input to serialize it as JSON. **Save File** with that text as input, **Ask Where to Save** off, the local **DropI Pending** folder selected, **Subpath** `[ID].json`, and **Overwrite If File Exists** off. Set `Pending File` to the **Save File** output. If there is no file output, stop before any network action.
9. In the `Retry pending` menu branch, **Get Contents of Folder** using the same local folder with recursion off. If empty, stop. **Choose from List** with those files, selecting one file. Set `Pending File` to the chosen file. Use this option on the next run when back online. Repeat for each pending file. A retry jumps past the capture, UUID generation and save actions and uses the file as it was saved.

### Send and confirm

10. After **End Menu**, **Get Text from Input** on `Pending File` → **Get Dictionary from Input** → **Get Dictionary Value** for `id` and `input_type`. Keep these outputs as `Queued ID` and `Queued Type`. If the ID is missing or fails the UUID pattern above, stop. Run one submission at a time.
11. **Ask for Input**, type **Text**, prompt `DropI device token`, with an empty default. Assign `Device Token`. **Match Text** with `^[A-Za-z0-9_-]{43,128}$` on that variable. Stop on no match. A cancelled token prompt leaves the file pending.
12. **URL** with `[Capture URL]` → **Get Contents of URL**, method **POST**, headers `Authorization: Bearer [Device Token]` (one space after `Bearer`) and `Content-Type: application/json`. Set **Request Body** to **File**, with `[Pending File]` as the body. Send the saved JSON file directly. [Apple’s HTTP request action](https://support.apple.com/guide/shortcuts/apd58d46713f/ios)
13. **Get Dictionary from Input** on the response. Read `id`, `source`, `input_type` and `received_at` via **Get Dictionary Value**. Use nested **If** actions to reach deletion only if `id` equals `Queued ID`, `source` equals `ios_shortcut`, `input_type` equals `Queued Type`, and `received_at` has a value. Then **Delete Files** on that exact `Pending File` → **Show Notification** with `Synced` → **Stop This Shortcut**. If iOS asks, confirm the single acknowledged file. After the nested checks, add **Show Notification** with `Still pending` for responses that reach this point.

An initial create returns HTTP **201** with the following record shape. An identical retry returns **200** with the original `received_at` and the current `text`, which may have been edited in the Inbox. The built-in URL action supplies the response body, so the shortcut checks the acknowledgement fields. It does not compare display text. There is no unattended retry. A network or HTTP action error may end the run immediately, after the file has been saved. Keep the file for retry if the acknowledgement was lost. For rejected credentials, enter the correct token for the same server on retry. Keep a rejected or conflicting file for inspection. HTTP **409** with `capture_id_conflict` or `capture_deleted` is terminal for that payload. [API responses and retry rules](../docs/api.md#captures)

```json
{
  "id": "b9fc4fd8-bcd7-4b54-8f47-7a3e10764a5d",
  "raw_text": "Try a shorter captured flow.",
  "text": "Try a shorter capture flow.",
  "captured_at": "2026-11-28T12:20:00.000000Z",
  "received_at": "2026-11-28T12:20:03.004200Z",
  "source": "ios_shortcut",
  "input_type": "voice"
}
```

## Quick access

- In each shortcut’s editor, open **Details → Add to Home Screen → Add**. [Apple’s shortcut placement guide](https://support.apple.com/guide/shortcuts/apd735880972/ios)
- On iOS 18 or later, if **Shortcut** is offered in the Lock Screen control gallery, touch and hold the Lock Screen, unlock, then choose **Customize → Lock Screen**. Remove a bottom control, tap its empty slot, add **Shortcut**, select **DropI Text** or **DropI Voice**, and tap **Done**. Test invocation from the Lock Screen. Interactive prompts and access to protected files may require unlocking. Use the Home Screen icons if the control is unavailable. [iOS 18 Shortcuts changes](https://support.apple.com/121131) · [Lock Screen controls](https://support.apple.com/guide/iphone/iph4d0e6c351/ios)

## Verify on the iPhone during final testing

1. In the Shortcuts app, run both shortcuts against the authorized HTTPS host with disposable data. Allow the selected local folder, exact server host, and Voice dictation if iOS asks. Check each record in the web Inbox for **iOS Shortcut** and the correct kind. For Voice, correct a word during review and compare the display text with **Original transcript**. Confirm cancelled, empty and whitespace-only inputs create neither a file nor a record.
2. With airplane mode on and Wi-Fi off, run **DropI Text**. Check in Files that the pending JSON exists and contains the original UUID, timestamp and both text fields. Use a disposable thought containing a quotation mark and a line break to check serialization. Reconnect, choose **Retry pending**, select that file, and confirm one record with the same UUID and capture time. To test an identical retry, use a disposable file retained by cancelling acknowledged deletion, if iOS offers the prompt. Retry and verify that the count and `received_at` are unchanged. Confirm failed requests or malformed acknowledgements leave the file in place.
3. Confirm that the installed OS can select the local folder, serialize and save the dictionary, send the saved file as JSON, parse the response and delete the exact file. If any of these actions or the acknowledgement check is unavailable, keep existing pending files and use the PWA for new offline text. Launch the installed PWA and sign in online first. Wait for the offline shell, then save from the signed-in app. Check **Pending** while offline and **Synced** after reconnecting with DropI open. Sign in again online if iOS closes the session. [PWA device checklist](../docs/web.md#iphone-safari-and-home-screen)
