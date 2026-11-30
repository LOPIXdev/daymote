# DAYMOTE — Master Development Plan V1
## PART 2 / 3 — Application & Capture Experience

**Durum:** Onaylanan geliştirme iskeletinin devamı · 30 Kasım 2026  
**Kapsam:** SP4–SP5 / 8 adım · İngilizce ürün, kod, teknik dokümantasyon ve Codex promptları; Türkçe okuyucu açıklamaları.  
**Hedef:** Part 1'in güvenli anı ve medya altyapısını, Android telefon, Wear OS prototipi ve responsive web üzerinden gerçek, düşük sürtünmeli bir ürün deneyimine dönüştürmek.

> Minimum effort, maximum expression. Capture first, organize later.

Bu part'ta kullanıcı kendine snap gönderir gibi metin, dikte, ham ses, fotoğraf, video veya ekran görüntüsü yakalayıp özel anı havuzuna gönderebilecek bir uygulama geliştirir. Kayıt deneyimi hızlı, günlük okuma deneyimi sakin ve düzenli olmalı. AI editörü Part 3'te gelir; final logo ve görsel kimlik çalışmaları SP7 sonrasına kalır. Burada oluşturulan tasarım işlevsel, tutarlı, responsive ve sonradan cilalanabilir olmalıdır; geçici ve kötü bir arayüz hedeflenmez.

## 1. Başlangıç bağlamı ve sözleşmeler

| Referans | Kullanım |
|---|---|
| `DAYMOTE_MASTER_V2.md` | Capture, Original Timeline, kullanıcı deneyimi, ürün vizyonu |
| `DAYMOTE_MDP_V1_PART_1.md` | Bağlayıcı çalışma düzeni, SP1–SP3 ve veri/medya sözleşmeleri |
| `DROP_I_TECHNICAL_FOUNDATION_AUDIT_FOR_DAYMOTE.md` | §§6–11, 14, 16–18: native, Wear, browser ve transfer riskleri |
| `DayMote-DropI-Technical-Foundation-Handoff.md` | SF.1–SF.4 geçmişi, kaynak transferi, test kanıtı |
| `AGENTS.md`, `docs/handoffs/SP3_HANDOFF.md`, `docs/DEFERRED_QA_REGISTER.md` | Gerçek repo durumu, sonraki faza aktarılan karar ve açık QA maddeleri |
| `docs/auth-contract.md`, `docs/memory-contract.md`, `docs/api.md`, `docs/media-contract.md` | Part 1'de oluşturulacak gerçek uygulama sözleşmeleri |

DropI kaynak referansı `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb` (SF.4). Burada yeniden DropI import edilmez; Part 1 sonunda Daymote'da oluşan, onaylanmış kod ve belgeler kullanılır. Part 1 henüz uygulanmadığı için bu plan kesin endpoint isimleri veya yeni sınıf yolları uydurmaz. Codex, gerçek SP3 handoff ve kaynak üzerinden bunları tespit eder; sapma varsa raporlar, sözleşmeyi sessizce değiştirmez. Eski `CaptureApi`, `NativeRuntime`, `MobileWorkspace`, `WatchWorkspace`, `web/src/queue.ts` ve benzeri isimler kaynak kökenini gösterir; Daymote'da yeniden adlandırılmış olabilir.

### Part 2 giriş kapısı

SP3.4 PASS veya PASS — DEFERRED QA kararı ve kullanıcı commit'i gerekir. Özel medya store, API, native/web transfer katmanı, stable memory/asset UUID, capture/receipt timestamp ayrımı, scoped credentials, doğrulanmış receipt ve QA register hazır olmalıdır. SP3 kritik güvenlik/veri kaybı veya contract hatası taşıyorsa SP4'e geçilmez; ilgili adımda çözülür. Fiziksel cihazın henüz test edilmemesi tek başına giriş engeli değildir.

### Üç part içindeki yerimiz

| Part | Fazlar | Adımlar | Çıkış |
|---|---|---:|---|
| 1 | SP1–SP3 | 11 | Foundation & Core Infrastructure |
| 2 | SP4–SP5 | 8 | Application & Capture Experience |
| 3 | SP6–SP7 | 6 | Intelligence & Release Candidate |

Toplam 7 SP ailesi, 25 adım. Bu part sonu 19/25 plan adımı kapsamına ulaşır; iş yükü veya süre yüzdesi değildir. SFIX/UX aileleri ve ayrı teknik geliştirme sohbeti handoff'u bu dosyaya dahil değildir.

## 2. Çalışma kuralları (Part 1 ile aynı)

Her faz ayrı Codex session; her adımın İngilizce promptu bağımsız kopyalanır. Codex yalnızca mevcut adımı tamamlar ve kısa ama kanıta dayalı rapor verir. Kullanıcı bu raporu teknik geliştirme sohbetine aktarır; PASS veya PASS — DEFERRED QA onayı sonrası önerilen commit mesajıyla manuel commit alır. Codex stage/commit/push/tag/deploy yapmaz. HOLD veya FAIL halinde aynı adımda kalınır.

SP1–SP7 boyunca manuel cihaz, tarayıcı veya UX testi yoktur. Kullanıcıdan cihaz kurması, kamera/mikrofon denemesi, ekrana tıklaması ya da APK yüklemesi istenmez. Mevcut güvenli emülatör, headless browser ve otomatik screenshot uygundur; fiziksel cihaz seçilmez. Donanım doğrulamasının ertelenmesi, mevcut otomatik testin yapılmamasını veya gerçek hatanın örtülmesini haklı çıkarmaz. Özellikle UI adımlarında sadece build PASS yeterli değildir: state testleri, gerçek transport/fixture senaryoları ve uygulanabilir otomatik arayüz kanıtları beklenir. Screenshot üretilebiliyorsa üretilir ve gözlemlenebilen kusurlar raporlanır; görüntü hiç incelenmediyse tasarım onayı iddia edilmez. Raporlarda mock, emulator, browser ve gerçek backend kanıtı ayrı tutulur.

| Statü | Anlamı |
|---|---|
| PASS | Otomatik kabul kapıları geçildi, kritik açık yok. |
| PASS — DEFERRED QA | Otomatik kapılar geçildi; fiziksel/desteklenen ortam doğrulaması sonraya kayıtlı. |
| HOLD | Kritik bağımlılık veya otomatik kanıt eksik, güvenli ilerleme belirsiz. |
| FAIL | Zorunlu gate başarısız, güvenlik/veri kaybı/contract ya da ciddi regresyon var. |

Her yeni manuel belirsizlik `docs/DEFERRED_QA_REGISTER.md` içinde benzersiz ID, kaynak adım, platform, mevcut kanıt, eksik kanıt, risk, final test koşulu ve beklenen sonuçla izlenir. Fiziksel Wear kontrolü düşük öncelikli prototip QA'dır; ana Android/web geliştirmesini engellemez. Paylaşılan backend/queue'da ortaya çıkan gerçek güvenlik veya veri bütünlüğü hatası ise prototip gerekçesiyle atlanamaz.

Faz kapanışları SP4.4 ve SP5.4 içinde `docs/handoffs/SP4_HANDOFF.md` ve `docs/handoffs/SP5_HANDOFF.md` olarak oluşturulur. İlk prompt önceki handoff'u ve gerçek commit'i doğrular. Handoff, henüz alınmamış commit yerine pre-commit HEAD ve mevcut değişiklikleri kaydeder.

## 3. Part 2 ürün ve UX sınırları

| Yüzey | V1 yaklaşımı |
|---|---|
| Android | Native Compose, hızlı metin/dikte, gerçek ses, fotoğraf/video çekimi, galeri, güvenli upload, Today/entry detail |
| Wear OS | Standalone dikte ve minimum review/send, gerektiğinde metin fallback, yerel queue; prototip |
| Mobil web/PWA | Capture, Today, Archive, entry detail; kamera/mikrofon destekleniyorsa anlık kayıt, dosya seçme fallback |
| Desktop web | Metin, mikrofon, dosya seçme, screenshot paste, drag-and-drop, günlük okuma ve oynatma |
| Refined Journal | Part 2'de orijinal veriyle çakışmayan hazır navigasyon/extension point; gerçek editör Part 3 |
| iOS | Responsive web; native iOS/Shortcuts medya entegrasyonu zorunlu değil |

Her platform aynı authoritative private pool'u kullanır. Capture ekranı başlık, etiket, duygu veya kategori istemez; opsiyonel açıklama dışında zorunlu alan yükü yaratılmaz. V1 arayüzünde tek ana attachment + opsiyonel metin yeterlidir; Part 1'in çoklu attachment veri modelini bozmayız. Fotoğraf/ses/video gerçek byte olarak korunur. Dikte ham ses kaydı değildir. Ham ses otomatik transkripsiyon gerektirmez. Hiçbir AI sonucu veya sahte medya placeholder'ı gerçek kayıt yerine geçmez.

Local accepted ile server synced ayrılır: durable local save tamamlandığında Pending; actual byte progress mevcutsa Uploading; doğrulanmış finalization receipt sonrası Synced. Retryable/Blocked/Failed açık; iptal ve discard ayrı anlam taşır. Kayıt veya dosya seçiminden sonra sıraya alma hatasında orijinal yeniden denenebilir kalmalı. Medya ve auth limitleri SP3 sözleşmesinden gelir (Part 1 önerileri foto 15 MiB, ses 25 MiB, video 80 MiB; gerçekleşen değerler kontrol edilir). Desteklenmeyen codec/format, izin veya disk kotası açıkça bildirilir; orijinal sessizce dönüştürülmez veya atılmaz. Tarayıcı offline eviction ve app-close upload garantisi verilmez. Android WorkManager OS koşullarına bağlıdır.

İşlevsel tasarım: düzenli boşluklar, tipografi, görünür focus ve touch targets, tutarlı capture eylemi, açık upload durumları, erişilebilir labels, responsive yerleşim, sakin tarih bazlı timeline. Daymote bağımsız bir ürün gibi görünmeli. Final logo, marka paleti, ikon paketi, özel motion ve vitrin ekran görüntüleri sonraki finalizasyon işidir. Sentetik fixture'lar dışında kişisel veri kullanılmaz. Prototip saat için advanced raw audio, Tiles, complications, smart glasses, telefon relay veya geniş kapsamlı pairing UI yoktur.

## 4. Adım indeksi

| ID | Başlık | Boyut |
|---|---|---|
| SP4.1 | Android Foundation | Orta–Büyük |
| SP4.2 | Instant Media Capture | Orta–Büyük |
| SP4.3 | Video & Gallery Integration | Orta–Büyük |
| SP4.4 | Wear OS Prototype | Orta |
| SP5.1 | Web Workspace | Orta–Büyük |
| SP5.2 | Universal Capture | Orta–Büyük |
| SP5.3 | Desktop Productivity | Orta–Büyük |
| SP5.4 | Responsive Experience | Orta–Büyük |

Her promptun altında commit önerisi bulunur. Ayrı manuel test veya ayrı handoff promptu yoktur.

---

## 5. SP4 — Native & Wearable Experience

Faz çıktısı: Android telefonun ana capture ve görüntüleme deneyimi; kapsamı sınırlı standalone Wear OS prototipi.

### SP4.1 — Android Foundation

**Boyut:** Orta–Büyük  
**Amaç:** Android telefonun Daymote capture kabuğunu ve metin/dikte dikey akışını kurmak.

**Codex prompt (English)**

```text
SP4.1 — Android Foundation

Phase initialization: Read Daymote AGENTS.md, the current plan (if present), docs/DEFERRED_QA_REGISTER.md and docs/handoffs/SP3_HANDOFF.md. Verify the prior phase's recorded pre-commit HEAD and scope against the actual committed tree; review its contracts, source map, executed gates and open risks. Carry the decisions forward. If an essential prior gate is unresolved, report HOLD rather than guessing or redoing work. Do not alter the prior handoff to hide a discrepancy.

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Read the actual SP3 handoff, auth/memory/API/media contracts, shared Kotlin transport and native outbox interfaces. Inspect the isolated Android Gradle modules (:core, :native, :mobile, :wear), the inherited mobile activity/Compose/ViewModel and speech adapter, and current tests. Keep the pinned toolchain and the existing shared transport, Keystore and WorkManager architecture. Do not copy or revive the old DropI Inbox contract. Use the Daymote app ID and independent credentials already established. Do not change API or storage semantics simply to simplify a screen; if a real contract deficiency is found, report it with tests and a bounded correction only when necessary for this step.

Build the Android phone's functional app shell with a fast Capture entry, Today timeline, minimal date navigation/entry details and a compact Connection/Settings surface. Prefer a small Compose state model and clear navigation over a new navigation/framework dependency. Make Capture reachable directly at launch or one explicit action; no mandatory title/category. Today uses actual bounded day queries and the agreed journal timezone; local pending rows must not appear as duplicate server memories after acknowledgement. Use capture timestamp and stable tie-breaking from the contract, not upload time or DropI ten-minute grouping. Provide real loading, empty, offline, authorization and retry states. An offline cached or in-memory view must not be labelled a complete current archive. Keep connection secrets out of UI logs, previews and screenshots. Use the authorized phone scope, not the capture-only watch token. Revocation/connection changes must lock or clear stale remote views and never cross-route queued data.

Implement text capture and voice dictation as distinct input methods in the phone UI. Retain permission handling, provider capability checks, language choice (system, English, Turkish where supported), partial/final/cancel/error lifecycle, stale callback protection, and safe continuation from SF.1. Use the agreed complete accepted-transcript semantics rather than dropping later segments or marking user edits as raw. Preserve UUID/captured_at across review and retry; cancellation or a blank result is not a memory. Keep the draft if enqueue fails. Save locally before Pending, clear only at the correct durable acceptance point, show Synced only after matching server receipt. Provide actual retry/discard interactions using shared state; explicit discard confirmation must not delete unrelated content or a server-synced memory. Preserve SF.2 bounded read retry and SF.3 scheduling behavior.

Set up a small reusable visual/component vocabulary: clear labels, consistent spacing, primary capture action, 48 dp touch targets where practical, readable type, scroll/keyboard handling, no heavy brand work. Photo/audio/video entry points may be introduced as clearly unavailable until SP4.2–SP4.3; no inert controls presented as finished. Do not implement AI or advanced journal editing. Keep Wear build compatibility.

Automated verification: run targeted mobile/core/native tests and debug build; add ViewModel tests for successful typed save, dictation continuation, permission denied/provider unavailable, late/cancelled callbacks, durable queue failure/retry, stable identity/time, duplicate merge, session change and unauthorized list. Exercise actual API/queue contracts using the existing disposable backend or the already established HTTP fixtures; distinguish real HTTP integration from mocked state. If a safe emulator and test infrastructure are available, run a small automated launch/capture/navigation smoke and capture synthetic screenshots; never require hardware. Record unavailable emulator/UI evidence, Android keyboard/real speech and device-specific lifecycle risks as deferred QA. Acceptance: compilable Android shell with functional text/dictation and day navigation, honest status and no contract/security regression; capture media is next.
```

**Önerilen commit:** `SP4.1 - Build Android capture shell and text workflow`

### SP4.2 — Instant Media Capture

**Boyut:** Orta–Büyük  
**Amaç:** Telefonda anlık fotoğraf ve ham ses kaydını güvenli yerel staging ve upload akışına bağlamak.

**Codex prompt (English)**

```text
SP4.2 — Instant Media Capture

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Implement real Android phone photo capture and original audio recording using the SP3 media transfer layer. Inspect the native shared file staging API, memory/asset manifest, state machine and actual limits first; keep transfer logic in the shared native layer, and UI/device lifecycle in mobile. Prefer platform Activity Result camera capture with an app-owned output URI/FileProvider or an equally small supported camera solution. Do not use a thumbnail-only result as the original image. Use minimal permissions appropriate to the selected approach, private staging paths and temporary URI grants; revoke/clean up unused grants. If direct camera permission is not needed by the chosen contract, do not request it. No external storage-wide access. The capture timestamp is established at the meaningful user action according to the documented contract; do not replace it with completion time or file metadata. Handle cancelled/empty/invalid results, no available camera, rotation/activity recreation and orphan temp files without creating a false ready memory.

Implement a separate Audio mode with a real recorder and private bounded original file, explicit start/stop/cancel, visible recording indicator and elapsed time, microphone permission and readable recovery errors. Use platform-supported format/container that matches the server allowlist, verify actual output length/type when recording stops, limit duration/bytes conservatively, and handle interruption, permission denial/revocation, recorder failure, lifecycle transitions and storage pressure. Do not record silently in the background or introduce a foreground service unless absolutely required by an approved feature; foreground capture is sufficient for V1. Release hardware and resources on all exits; protect against multiple start/stop calls and late callbacks. Audio is not dictation, does not require STT and is never represented by a fake transcript. Do not run simultaneous recorder/recognizer unless proven safe and requested. Optional playback preview uses the staged original; do not re-encode or silently discard it.

For photo, show a simple preview with Retake/Cancel/Send and optional note; for audio, show a review with Play/Cancel/Send where the platform supports it. Keep the number of interactions low, with no mandatory text. On Send, persist the durable app-private file plus manifest/job using SP3, validate size/type, create stable memory and asset IDs, and surface real Pending/upload progress/retry/blocked/synced. Preserve the local source when staging or enqueue fails, and never remove accepted originals until verified finalization or explicit safe discard. If the UI is recreated, recover staged/accepted work where supported rather than falsely claiming an empty state. Use lifecycle-aware cancellation and ensure a late recorder/camera callback cannot send to a changed owner/destination. Distinguish cancelling capture before local acceptance from discarding a queued or possibly uploaded job; follow the server cleanup contract.

Provide accessible labels and state transitions in the existing Compose shell. Add targeted state tests with fake camera/recorder adapters and real temporary file fixtures: permission/cancel, empty output, stop/start race, limit reached, staging failure, app state recreation where feasible, stable IDs, failed upload and retained bytes, finalized acknowledgement, photo/audio media-only and optional text. Test FileProvider/manifest declarations and actual shared upload integration with valid fixture files. Run relevant mobile/native/core tests and debug build; use safe emulator or automated synthetic recording/camera injection only if available, and explicitly report simulated versus real device evidence. Add deferred QA entries for physical camera output, real mic interruption, format playback, process death, and permission behavior. Acceptance: real platform capture paths exist, validated media flows through the real transfer contract, tests prove no false success or silent loss, and physical quality remains deferred.
```

**Önerilen commit:** `SP4.2 - Implement instant photo and original audio capture`

### SP4.3 — Video & Gallery Integration

**Boyut:** Orta–Büyük  
**Amaç:** Video çekimi, galeriden dosya seçimi, güvenli medya aktarımı ve native görüntülemeyi tamamlamak.

**Codex prompt (English)**

```text
SP4.3 — Video & Gallery Integration

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Extend the Android phone Capture flow with real short video capture and photo/video/audio file import. Use the smallest practical platform integration (Activity Result video capture with an app-owned output URI, system Photo Picker or document picker with appropriate fallback). Keep the actual SP3 allowlist, byte/duration policies and private storage boundaries; do not assume all device-generated HEIC/HEVC or other codecs are supported. Do not silently transcode original files. When unsupported media is selected, display a precise error and allow a supported alternative without destroying the source. Use URI permissions minimally and copy selected content into durable app-private staging while access is valid, or use the proven persisted reference contract. Never enqueue a bare ephemeral content URI, trust an untrusted filename/path, or load a large video wholly into RAM. Enforce actual bytes with bounded streaming even when size metadata is unknown; handle provider errors, cancellation, unknown size and low storage. Capture/import action time is the timeline default unless the existing contract says otherwise; EXIF/creation metadata is not silently used as capture time.

Provide photo/video/audio selection, preview where supported, optional note, Send, Retake/reselect and Cancel. Video capture must have an explicit user-initiated start/stop path (the system camera UI may supply controls), defined supported size/duration and an honest result. If the external camera ignores duration/size hints, enforce actual output limits after capture before enqueue; avoid claiming a hard recording cap that the OS does not guarantee. No background camera/microphone capture. Use shared SP3 per-asset transfer status, actual byte progress when available, durable retry and cancellation semantics, so failures never lose an accepted file or block unrelated text items forever. Do not retry terminal invalid files indefinitely. Maintain existing phone capture/dictation and pending state behavior. Add Android system share-target support only if it is small, uses the same staging pipeline and is safely testable; it is optional and must not jeopardize the core camera/gallery path. If implemented, handle MIME mismatch, permission grants, unknown sender and multiple input intents safely; no implicit auto-send.

Complete the native Today/entry detail presentation for text, photo, audio and video. Use authorized private media retrieval, including required headers and range behavior, with bounded rendering/playback and graceful fallback for unsupported formats. Reuse a small native player solution compatible with the existing toolchain; if a dependency is necessary, justify and pin it rather than upgrading the stack. Never put bearer values in URLs or send credentials to arbitrary redirects; do not store private media in public/shared caches. Release player resources on navigation/lifecycle changes, prevent unintended autoplay, and distinguish local pending preview from server-ready files. Support explicit memory deletion via existing scoped tombstone/cleanup behavior with confirmation and honest failure feedback. No AI/refinement editor here.

Automated verification: test picker and camera adapter outcomes, URI copy/reopen, invalid/oversized content and unknown length, cancellation, durable local acceptance, auth switch, interrupted upload/lost acknowledgement, retry/progress and playback/error state mapping using fixtures and actual shared layer. Verify text/photo/audio regressions and video upload round trip with synthetic media; no false Synced before all required assets finalize. Run relevant backend contract tests if touched, Kotlin core/native/mobile tests, mobile debug build and manifest inspection. Use a safe emulator for automated smoke if available, with screenshots of capture, pending and mixed-media day/detail; do not call generated thumbnails proof of physical codec support. Document real camera/recorder/picker/video playback/permission/storage cases for deferred QA, including share-target only if implemented. Acceptance: Android V1 capture methods and actual private media retrieval wired to the common memory pool; critical failures handled, no dead primary controls, no physical validation claim.
```

**Önerilen commit:** `SP4.3 - Complete native video gallery and media playback`

### SP4.4 — Wear OS Prototype

**Boyut:** Orta  
**Amaç:** Mevcut standalone saat altyapısını düşük kapsamlı, portföye uygun Daymote prototipine dönüştürmek ve SP4 handoff oluşturmak.

**Codex prompt (English)**

```text
SP4.4 — Wear OS Prototype

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Implement the deliberately bounded Wear OS prototype. Review the inherited Wear activity, WatchWorkspace/WatchApp, shared Kotlin/native outbox and the DropI SF.3 retry evidence. Preserve Daymote's standalone app ID, round-screen Compose shell and direct authenticated backend path with its own device provisioning; do not introduce phone relay, complex pairing, companion sync or a second backend. Use independently revocable capture-only credentials and the minimal acknowledgement contract from SP2/SP3. Capture-only must not gain list/read/edit/download permissions or expose a private archive. No camera/video, original audio recorder, Tiles, complications, smart glasses or advanced watch personalization in V1.

Optimize for a user opening the watch, speaking, reviewing the returned final transcript and sending with minimal interactions. Use delegated system recognizer where supported; keep keyboard/text fallback only for unavailable/failed recognition or provisioning/review. Preserve exact accepted transcript as original and stable identity/time through review. Show explicit cancel/no-match/permission/provider/network errors; do not claim offline dictation or physical support. Use the existing secure provisioning and shared persistent queue: Save means local durability; Pending, Retry queued, Blocked and Synced mean different things. Show per-memory status as supported; if only a limited last-ack mechanism remains, label it honestly and do not imply a full watch delivery history. Retry must use the preserved SF.3 replacement semantics without bypassing OS constraints; explicit discard cannot erase unrelated records. Handle auth failure and re-enrollment without leaking or misrouting pending entries. Keep touch targets and round layouts readable, with minimal scrolling and no final branding effort.

Verify at least the watch state transitions with unit/fake provider tests: final result, no match/cancel, text fallback, unconfigured device, enqueue error, pending and valid/invalid ack, stable time/UUID, scope isolation and blocked/retry handling. Run shared transport/outbox regression, Wear unit tests and :wear:assembleDebug plus release manifest inspection; verify standalone metadata, app ID, release cleartext policy and actual APK path. Use a safe existing Wear emulator only if available for automated launch or disposable server capture smoke. If no emulator, record missing coverage; do not request physical Watch8 setup or elaborate ADB troubleshooting. Existing DropI physical Watch8 direct POST remained unverified; explicitly carry that risk forward. A watch-specific runtime uncertainty is nonblocking for core Android/web and can remain prototype QA. A shared auth, data-loss or build regression is not waived. Use the narrowest safe fix for any watch build issue; avoid expanding this step into a hardware stabilization project. Record actual prototype status if a required build is blocked; do not mark it working without evidence.

Run SP4 cumulative mobile/native/core/Wear unit/build gates and relevant integration regressions. Update English native docs with phone capture flows, media format/permissions, device provisioning, artifact paths, watch limitations and concrete deferred tests. Provide a concise phone/watch capability matrix and capture state contract for SP5, including shared API limits and observed integration results. Acceptance: phone capture implementation is ready for automated integration, Wear prototype builds and has tested state/transport wiring; real watch direct delivery and audio quality are not certified. No final release claim.

Phase closure — within this step, not a separate task: Create docs/handoffs/SP4_HANDOFF.md in English after verification. Include phase/step outcomes, source provenance, actual pre-commit HEAD and final changed-file summary (do not invent a future commit), implemented architecture and source paths/symbols, contracts/config and safe run commands, executed commands/test evidence and failures/skips, inherited and new deferred QA IDs, decisions/known limitations, dependencies and precise entry conditions for the next phase. Include a concise platform capability matrix separating implemented, automated/emulated, physical unverified and intentionally excluded features. Update docs/DEFERRED_QA_REGISTER.md cumulatively. Record unresolved gates honestly; a handoff is not a release certificate.
```

**Önerilen commit:** `SP4.4 - Integrate standalone Wear OS capture prototype`

---

## 6. SP5 — Web Application & Functional UX

Faz çıktısı: responsive web/PWA, hızlı multimedya capture, masaüstü upload ve orijinal günlük görünümü.

### SP5.1 — Web Workspace

**Boyut:** Orta–Büyük  
**Amaç:** Web tarafında Capture, Today, Archive ve entry detail için bağımsız işlevsel Daymote arayüzü kurmak.

**Codex prompt (English)**

```text
SP5.1 — Web Workspace

Phase initialization: Read Daymote AGENTS.md, the current plan (if present), docs/DEFERRED_QA_REGISTER.md and docs/handoffs/SP4_HANDOFF.md. Verify the prior phase's recorded pre-commit HEAD and scope against the actual committed tree; review its contracts, source map, executed gates and open risks. Carry the decisions forward. If an essential prior gate is unresolved, report HOLD rather than guessing or redoing work. Do not alter the prior handoff to hide a discrepancy.

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Read the real SP4 handoff and Part 1 web/API/media contracts. Inspect the current React 19/Vite/TypeScript app, session and queue modules, service worker and browser harness. Retain the pinned lockfile, same-origin cookie/CSRF, private no-store policy, shell-only caching and authenticated API client. Avoid new frameworks, large UI libraries or a broad redesign of the transport. Use a small navigation scheme suited to today/archive/detail and future journal mode, with stable accessible navigation and back/forward behavior where practical. If routing needs a new dependency, justify the smallest option; do not upgrade React or the build stack.

Build a coherent Daymote web workspace in English: a prominent quick Capture action, Today with journal date and chronological memory cards, Archive with simple date selection/previous-next navigation, Entry detail and compact settings/session controls. Use actual bounded day/page queries, stable order and agreed timezone from the backend; never fetch the entire lifetime archive to render a day. Avoid race conditions when date/session changes, cancel or ignore stale responses, merge local pending memories with authorized server records by identity, and ensure a late acknowledgement does not duplicate or move an entry to the wrong day. Handle midnight/late arrival, loading, empty, offline stale view, errors and explicit refresh. Keep private data from a previous session out of the current UI. Logout/session expiry must lock the archive and preserve only correctly scoped durable pending work. Keep a clear distinction between captured and received timestamps where useful.

Use real text capture, keyboard shortcut only when safe (respect composition and focus), optional detail/notes as permitted by the existing contract, and explicit Send with immediate durable Pending feedback. Integrate the existing queue status UI with meaningful retry/discard and confirmed server deletion; do not overload local discard with delete. Show type-specific memory card metadata and safe media component placeholders that are explicitly not implemented until SP5.3; use authenticated metadata only. A media-only memory must never show fabricated text. Original text and media stay read-only as source; do not implement AI or manual refined revision UI yet. Reserve an understandable extension point for Part 3 Original/Refined journal without inactive controls implying a finished feature.

Establish a light functional design system using existing CSS or small local primitives: semantic HTML, responsive main content, clearly distinguished quick-capture and journal reading zones, consistent spacing/typography, readable contrast, visible keyboard focus, labelled controls, accessible alerts/status, mobile safe areas and adequate tap targets. The goal is independent product identity and real usability, not final logo or full brand polish. Do not carry DropI's Inbox terminology or ten-minute grouping into the product.

Automated verification: run web unit/type/build and actual disposable Chromium integration. Test session/login, day navigation and query bounds, date race/late arrivals, text capture and queue failure/retry, pending/server dedupe, empty/error states, unauthorized response and logout privacy, exact original text and composition-safe keyboard input. Use controlled viewport tests for mobile and desktop and assert no critical overflow/navigation obstruction. Produce automated screenshots with synthetic data if the harness supports them; report file paths and whether inspected. Record unavailable browser engines/physical mobile checks in deferred QA. Acceptance: a real responsive workspace with reliable text capture/day read, clear navigation and honest state; media capture and playback follow.
```

**Önerilen commit:** `SP5.1 - Build responsive journal workspace and text capture`

### SP5.2 — Universal Capture

**Boyut:** Orta–Büyük  
**Amaç:** Responsive web üzerinde kamera, mikrofon, dosya seçme ve durable medya gönderimini tek hızlı capture deneyiminde birleştirmek.

**Codex prompt (English)**

```text
SP5.2 — Universal Capture

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Implement web/PWA quick capture for text, supported browser dictation, original audio recording, photo/video capture and media import. Reuse the SP5.1 workspace and Part 1 IndexedDB/Blob staging and transfer interface. Keep capture method selection immediately reachable, no mandatory title/tag, one primary media plus optional text is sufficient. Do not fork transfer logic or change limits to make UI demos pass. Use capability detection and secure-context checks, not user-agent assumptions. File input is the baseline for supported photo/video/audio; on mobile offer practical native camera capture via file input capture hints or a small in-browser camera path when feasible. A capture hint does not guarantee camera launch; distinguish actual tested browser behavior. Desktop live camera is not required. Provide an ordinary file-picker fallback when camera/microphone unsupported or denied. Never start camera or mic without explicit action.

Implement original audio via getUserMedia/MediaRecorder when supported; select a supported MIME using capability checks and the actual SP3 allowlist, handle permission denial, missing device, start/stop/cancel, stream interruption, visibility/navigation and recorder errors. Show visible recording state and elapsed time, enforce bounded duration/bytes and stop/release all tracks/object URLs on cancel, completion, error or unmount. Do not accumulate unbounded chunks, record in background or silently convert formats. For in-browser photo/video capture, if implemented, apply the same permission/lifecycle/bounds policy; otherwise use the real file input capture workflow and explain platform limitations. Photo/video preview or audio playback before Send should use local object URLs and clean them up. Dictation is distinct from recorded audio: use existing browser/OS dictation support or an explicitly supported speech recognition adapter; do not claim universal Web Speech or offline recognition. Unsupported browser dictation must have an honest keyboard/OS-dictation fallback. No mandatory transcription or provider integration in this step.

On Send, validate allowed type/actual bytes and persist the Blob plus manifest/IDs/time in the durable queue before reporting local acceptance. Preserve draft and original when quota/storage/staging fails; do not reset until safe. Handle source file selection cancellation, same file reselect, rapid double Send, concurrent capture/session changes, failed upload, offline reload and retry. Use actual transfer bytes/progress where available, otherwise indeterminate; Synced requires validated finalization. Provide accessible status, actionable unsupported format/size/auth errors and retry/discard controls. Do not promise upload after closing the PWA, durable storage beyond browser quota/eviction or automatic permission recovery. Keep all private content outside service worker shell caches. Do not add AI or final visual polish.

Automated verification: use synthetic valid image/audio/video fixtures via file inputs, mocked or fake media adapters for permission/recorder events, actual browser API capability checks where automation permits, and the real disposable backend for upload and readback integrity. Cover permission denial/unsupported, stop/cancel/resource cleanup, invalid type/size, quota failure, duplicate Send, stable capture time, offline staging/reload, lost acknowledgement/retry and session-scope isolation. Verify failure never reports Synced and valid media-only entries appear in the correct day. Run web unit/type/build, browser integration at mobile and desktop sizes, and backend contract tests if modified. Label mocked recording as mocked, not hardware acceptance. Record Android Chrome/iPhone Safari/PWA camera, microphone, file formats, browser permissions and storage behavior in QA register. Acceptance: usable web capture with working actual file transfer and implemented platform-dependent recording paths, no dummy media or unsupported-feature dead ends.
```

**Önerilen commit:** `SP5.2 - Implement universal web media capture and upload`

### SP5.3 — Desktop Productivity

**Boyut:** Orta–Büyük  
**Amaç:** Masaüstü ekran görüntüsü/paste/drop ve tüm web yüzeylerinde güvenli medya görüntüleme deneyimini tamamlamak.

**Codex prompt (English)**

```text
SP5.3 — Desktop Productivity

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Complete desktop-first low-friction capture using the same SP5.2 staging path: clipboard image paste, drag-and-drop and standard file selection. Focus image paste on an explicit capture target or appropriate composer context; preserve ordinary text paste, browser shortcuts, IME composition and editable fields. Never read clipboard contents automatically on page load or in the background. Use user-initiated paste event clipboard items/files or permission-based clipboard read only if supported and clearly requested. For screenshots, accept supported image types and create a meaningful display filename if none exists, without trusting user-provided paths. Handle mixed clipboard items, unsupported MIME, empty clipboard, multiple files and drop cancellation; V1 can accept one main asset with a clear selection/error policy. Avoid silently ignoring extra items or creating duplicate memories; no mandatory caption or automatic upload without a clear Send action. Make drag-and-drop accessible through the same visible file-picker alternative; prevent browser navigation on intentional file drops only in the appropriate target. No general document attachments or directory import.

Implement type-specific timeline cards and entry detail for real private photos, audio and videos. Use the authenticated same-origin retrieval contract; preserve normal range behavior for audio/video and verify that required auth is present. If media elements cannot send custom headers, use the existing cookie-authenticated web route or a documented bounded alternative; do not leak secrets in URLs, introduce public media links, bypass authorization or fetch entire large video as an unbounded Blob. Never cache private responses in the public service worker. Use native browser controls or small accessible wrappers, no autoplay, lazy/bounded image loading and meaningful loading/error/unsupported states. Release object URLs and player resources on navigation or session change; hide old user media immediately when access changes. Keep source bytes unmodified, show actual capture timestamp, optional note and file type. Pending attachments may show local previews when available, but pending/failed must not appear server-ready. Provide explicit authorized original download only if the existing endpoint supports it safely; respect deletion and expired sessions. Avoid fake video thumbnails or static waveforms implying processed media when none exists.

Make Today/Archive suitable for a realistic mixed-media day: chronological cards, readable text, appropriate image aspect handling, compact audio/video controls, bounded day paging and entry detail. Keep the capture action discoverable on desktop and mobile. Provide keyboard-friendly paste/drop zone, focused error feedback and non-blocking upload progress. Original Timeline is authoritative; Part 3 will implement refined revisions and AI controls. No image editing, automatic transcription, search platform, or advanced media processing.

Automated verification: test paste/drop handling using synthetic ClipboardEvent/DataTransfer or available browser clipboard facilities, ordinary text paste regression, unsupported/multiple/empty input, no duplicate Send, actual upload of screenshot bytes, private media read and byte-range tests, deletion/access denial, stale session/media error and pending preview cleanup. Include browser integration with a real disposable backend showing text/photo/audio/video in chronological day and verifying stored originals. Verify mobile picker remains usable and desktop keyboard navigation works. Run web unit/type/build and browser tests, relevant backend/media tests if touched; capture automated desktop mixed-day and mobile screenshots if available and identify inspection limitations. Real OS clipboard, hardware playback/codecs and iOS engine behavior remain deferred QA. Acceptance: practical screenshot and drag/drop workflows, private usable mixed-media timeline, safe fallbacks, no regression to capture or privacy.
```

**Önerilen commit:** `SP5.3 - Add desktop capture and private media timeline`

### SP5.4 — Responsive Experience

**Boyut:** Orta–Büyük  
**Amaç:** Web ve native entegrasyonunu işlevsel UX açısından toparlamak, otomatik tarayıcı regresyonu ile SP5 handoff oluşturmak.

**Codex prompt (English)**

```text
SP5.4 — Responsive Experience

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Consolidate the Part 2 web experience and check cross-platform consistency without starting final branding or AI work. Inspect all SP5 changes and existing native contracts, QA register and available tests. Fix bounded functional usability defects that evidence reveals: capture discoverability, keyboard/focus, responsive layout and scroll, modal/navigation conflicts, state clarity, mixed-media card clipping, loading/empty/error handling, date switching and upload progress/retry visibility. Keep an English product vocabulary consistent across web and phone (Capture, Today, Archive, Original Timeline, Pending, Uploading, Synced, Blocked/Failed). Use small local CSS/component refinements, not a new visual framework or full rebranding. Keep a clear, responsive daily timeline, with visible primary action and reduced-motion preference. Ensure semantic landmarks, labelled inputs/buttons, focus restoration, accessible status announcements, contrast/readability and adequate touch targets. Avoid intrusive reminders, mandatory tagging or extra confirmation except for destructive actions. Do not add final logo, bespoke icon pack, complex animations, marketing assets, AI refinement or advanced search.

Review behavior at representative viewports (e.g. 360/390 px, 768 px, 1024 px and 1440 px) with automated Chromium and additional already-available browser engines where feasible; do not install new global tools or use physical browser testing. Check horizontal overflow, keyboard focus, modal/dialog fit, safe-area behavior where simulatable, upload state visibility, long multilingual text, empty and dense mixed-media days, and accessible controls. Use automated screenshots with synthetic content as evidence, save only in ignored or agreed artifact paths and do not commit personal data/generated artifacts. If screenshot inspection is supported, inspect and report concrete issues fixed and remaining limits; if not, state that only screenshot generation or DOM assertions were done. No user interaction requested. Screen-reader and physical mobile keyboard/camera behavior remain deferred; do not claim accessibility certification.

Verify real web production build, PWA manifest and cache versioning, shell-only caching, no private media or API response in Cache Storage, same-origin auth/CSRF, safe offline reload and foreground queue recovery. Check routing and service worker fallbacks without broadening private cache scope. Demonstrate a disposable integration scenario with at least two independently scoped client paths where feasible: text capture and media upload from web, independent authorized read or shared Kotlin HTTP fixture, correct day ordering, original bytes, pending retry and single record after duplicate/replayed acknowledgement. Clearly identify which paths exercise real backend and which are mocks; no physical Android/Wear delivery claim. Check native regression/build after shared contract changes, and ensure no watch-specific requirement blocks web completion unless it exposes a shared correctness issue.

Run cumulative relevant SP4/SP5 verification: backend/API/media regression; web unit, typecheck, production build, Chromium integration including text, camera/picker/recording simulation as available, paste/drop, private playback, session expiration, offline and error states; Kotlin core/native/mobile/Wear unit tests and debug builds (safe emulator only if available). Record exact command outcomes, counts, fixture/media limitations and skipped environments. Fix critical automated regressions within this step or HOLD. Preserve all previous deferred QA IDs and add only concrete unresolved behaviors with final acceptance conditions. Document actual supported formats/limits, platform capture capabilities, navigation and source paths, queue state and access contract. Give Part 3 precise integration points for original/refined journal views, revision API, accepted original data, day query/timezone, auth, synthetic AI fixture testing, and current UX components. Acceptance: functional responsive web and phone capture product plus bounded wearable prototype, verified private mixed-media flow, no dead core controls, no critical automated blockers. The AI/editor and release candidate are later; physical QA is still pending.

Phase closure — within this step, not a separate task: Create docs/handoffs/SP5_HANDOFF.md in English after verification. Include phase/step outcomes, source provenance, actual pre-commit HEAD and final changed-file summary (do not invent a future commit), implemented architecture and source paths/symbols, contracts/config and safe run commands, executed commands/test evidence and failures/skips, inherited and new deferred QA IDs, decisions/known limitations, dependencies and precise entry conditions for the next phase. Include a concise platform capability matrix separating implemented, automated/emulated, physical unverified and intentionally excluded features. Update docs/DEFERRED_QA_REGISTER.md cumulatively. Record unresolved gates honestly; a handoff is not a release certificate.
```

**Önerilen commit:** `SP5.4 - Verify responsive capture experience and close application phase`

---

## 7. Part 2 kapanış kapısı

Bu bölüm ek Codex promptu değildir. SP5.4 raporunu inceleyen teknik geliştirme sohbeti aşağıdaki kanıtları arar.

| Kapı | Beklenen sonuç |
|---|---|
| Android | Metin/dikte ve gerçek fotoğraf/ses/video capture + galeri yolu, durable transfer, Today/detail; ilgili otomatik test/build |
| Wear OS | Bağımsız capture-only prototip, dikte/review/queue, APK ve state testleri; fiziksel sync iddiası yok |
| Web | Responsive workspace, day/archive, text/media capture, screenshot/paste/drop, private playback |
| Upload | Local acceptance vs remote acknowledgement doğru ayrılmış, retry ve integrity sözleşmeleri korunmuş |
| Güvenlik | Private media, scope/CSRF/session izolasyonu, cache ve logout sınırları korunmuş |
| UX | İşlevsel tutarlı arayüz; otomatik viewport/state/keyboard kanıtı ve mevcutsa sentetik screenshot; final marka değil |
| Handoff | SP4 ve SP5 handoff, güncel QA register, Part 3 için revision/timeline integration map |

Kritik otomatik kapı başarısızsa ilgili adımda düzeltme yapılır. Gerçek kamera/mikrofon/galeri, codec, browser storage, Android OS background transfer ve Wear fiziksel ağ davranışları henüz doğrulanmadıysa açıkça ertelenir; bunlar build ve state testlerinin yerini tutmaz. SP5.4 PASS veya PASS — DEFERRED QA ve manuel commit sonrası Part 3 / SP6.1 için yeni session açılır. `docs/handoffs/SP5_HANDOFF.md`, `AGENTS.md` ve `docs/DEFERRED_QA_REGISTER.md` okunur. Artık yeni medya taşıma mimarisi kurmak yerine mevcut anı havuzu ve UI üzerinde Original/Refined Journal ve sınırlı AI editörü geliştirilir.

**Planlama notu:** Part 2, Part 1'in gelecekteki gerçek implementasyonunu görmeden hazırlanmıştır. Yeni dosya/sınıf isimleri, kamera/recorder API seçimi, playback bağımlılığı, codec seti, PWA tarayıcı yetenekleri ve güvenli ortamda emülatör mevcudiyeti Codex tarafından doğrulanacaktır. Platform capture API'leri için küçük, mevcut toolchain ile uyumlu çözüm tercih edilmiştir; sistem kamera/picker fallback'i, tek ana medya + opsiyonel metin, opsiyonel Android share target ve Wear dikte önceliği kapsam kararlarıdır. Başarı garantisi veya fiziksel test sonucu değildir. AI sağlayıcı seçimi, hosting, final branding, imzalama ve gerçek yayın onayı bu part'ta yapılmaz. Manuel QA SP7 sonrasına kalır.
