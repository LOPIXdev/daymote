# DAYMOTE — Master Development Plan V1
## PART 1 / 3 — Foundation & Core Infrastructure

**Durum:** Onaylanan iskeletin uygulama planı · 30 Kasım 2026  
**Kapsam:** SP1–SP3 / 11 adım · İngilizce ürün, kod ve Codex promptları; Türkçe geliştirici açıklamaları.  
**Hedef:** Part 2'ye bağımsız, otomatik olarak doğrulanmış, metin ve medya taşıyabilen teknik temel bırakmak. Bu dosya tek başına bir yayın onayı değildir.

> Minimum effort, maximum expression. Capture first, organize later.

Daymote, kendine özel bir snap gönderir gibi anı kaydetmeyi sağlayan, ses, yazı, fotoğraf ve videoyu ortak özel bir arşivde birleştiren kişisel günlük uygulamasıdır. DropI'nin hazır mühendislik altyapısını alır; ürün kimliği, veri alanı, medya yaşam döngüsü ve günlük deneyimi bağımsızdır. Hızlı portföy V1 hedeflenir; ilk sürümün gerçek bir backend'i ve çalışan akışları olmalı, ancak ileri özellikler ve fiziksel doğrulama daha sonraki aşamalara bırakılmalıdır.

## 1. Referanslar ve karar önceliği

| Belge | Kullanım |
|---|---|
| `DAYMOTE_MASTER_V2.md` | Ürün vizyonu, orijinal/refined ayrımı, multimedya kapsamı |
| `DROP_I_TECHNICAL_FOUNDATION_AUDIT_FOR_DAYMOTE.md` | Kaynak dosyaları ve mevcut implementasyon; özellikle §§4–5, 10–11, 13–19 |
| `DayMote-DropI-Technical-Foundation-Handoff.md` | Sabit kaynak sürümü, SF.1–SF.4 geçmişi, test ve güvenli aktarım prosedürü; özellikle §§2–7, 9–10 |
| Bu plan ve son geliştirici kararları | Daymote'un güncel geliştirme kapsamı ve çalışma kuralları |

Kaynak referansı: `LOPIXdev/dropI`, `main`, `6b326a4ae2beeabe2a2076abf0aecc4869c60ddb` (SF.4). Eski Windows yolu `C:\lopix\dropI` raporlanmıştır; gerçek yol doğrulanacaktır. DropI teknik regresyonu raporlanan PASS (50 sayılmış test, ayrıca Chromium ve build kontrolleri); fiziksel kabul ve final release HOLD. Bu kanıtlar Daymote testi değildir. Kaynak audit'i yeni test çalıştırmamıştır. Çelişki halinde mevcut kaynak kodu teknik davranış, güncel ürün planı ise Daymote gereksinimi açısından önceliklidir; fark raporlanır.

Güncel kararlar, önceki V2 vizyonundaki erken manuel test önerisinin ve saat ham ses hedefinin önüne geçer: SP1–SP7 boyunca kullanıcıya manuel test yüklenmez. Wear OS ilk prototiptir; dikte, yerel kuyruk, backend yolu ve APK/otomatik kanıt yeterli geliştirme hedefidir. Fiziksel sync veya ham ses doğrulanmadan kesin çalışan özellik diye sunulmaz. Saat ham ses, Tiles/complications ve akıllı gözlük sonraki sürüm konusudur. Android telefon ve responsive web çekirdektir. Logo, son renkler ve marka polish finalizasyona bırakılır; işlevsel UX geliştirme sırasında yapılır.

## 2. Üç part ve bağımlılık sırası

| Part | Faz | Adım | Teslim |
|---|---|---:|---|
| 1 | SP1 — Foundation & Product Isolation | 3 | Bağımsız ve yeniden üretilebilir kaynak temeli |
| 1 | SP2 — Memory Core & Backend | 4 | Kimlik, anı modeli, API, metin dikey akışı |
| 1 | SP3 — Multimedia Infrastructure | 4 | Özel medya store, API, dayanıklı transfer, bütünlük |
| 2 | SP4 — Native & Wearable Experience | 4 | Android capture ve Wear OS prototipi |
| 2 | SP5 — Web Application & Functional UX | 4 | Responsive web, hızlı capture, desktop upload ve medya UX |
| 3 | SP6 — AI & Journal Experience | 3 | Orijinal/refined günlük, kontrollü AI editörü |
| 3 | SP7 — Integration & Release Candidate | 3 | Otomatik regresyon, güvenlik, RC0 / Manual QA Pending |

Toplam 7 SP ailesi, 25 adım. Part 1: 11 adım; 3 faz kapanış handoff'u, ayrı adım değil. SFIX ve UX aileleri bu dokümanın parçası değildir. SP7 sonunda fiziksel doğrulama ve yayın kapıları ayrı kalır. Bu plan süre garantisi değildir.

## 3. Codex çalışma düzeni (tüm part'lar için)

Her faz ayrı session. Bir adımın İngilizce promptunu gönder; Codex yalnızca o adımı gerçekleştirir. Çıktıyı teknik geliştirme sohbetine ilet. PASS veya PASS — DEFERRED QA sonrası önerilen mesajla commit'i **sen** al. HOLD/FAIL ise aynı adımda düzeltme yapılır; yeni adıma geçilmez. Codex commit, stage, push, tag, deploy, cloud resource oluşturma veya izinsiz branch değişikliği yapmaz. Kaynak DropI repo salt okunur; Daymote repo üzerinde çalışılır. Önceden var olan kullanıcı değişikliklerine dokunulmaz. İşler orta/orta-büyük boyutludur; bir sorun çıkarsa bağımsız alt düzeltme yalnızca mevcut adım kapsamında kalır.

### Manuel test yok; otomatik kanıt var

- Fiziksel Android/Wear, manuel tarayıcı ve UX testleri SP1–SP7'de zorunlu değil; kullanıcıdan kamera açması, cihaz bağlaması, APK kurması, tıklaması veya doğrulama yapması istenmez. Kullanılabilir otomatik emulator/headless testleri uygundur; fiziksel cihazı otomatik seçme yoktur. Kurulu olmayan ortam, eksik donanım/secret/izin dürüstçe belirtilir.
- Testler gerçek uygulama koduna ve disposable ortam/fixture'lara dayanır. Mock ve emülatör sonuçları gerçek cihaz veya canlı servis sonucu diye yazılmaz. Testi geçirmek için davranış, assertion, validation veya güvenlik zayıflatılmaz; eski testler yeni sözleşmeye uyarlanırken gerekçe gösterilir.
- Her adımda ilgili unit/integration/build, gerektiğinde browser/screenshot ve başarısızlık senaryoları çalıştırılır. Yalnızca statik inceleme yeterli değildir, eğer otomatik test çalıştırılabiliyorsa. Önceki başarısızlıklar saklanmaz. Tüm suite her adımda zorunlu değil; faz kapanışında etkilenen tüm yüzeyler kontrol edilir.
- Geliştirilebilir bir donanım fonksiyonu fiziksel doğrulanmamış olabilir; ancak hatalı yetki kontrolü, kanıtlanmış veri kaybı, bozuk contract, kırılan build veya zorunlu otomatik testin başarısız olması sırf manuel test yok diye ertelenemez.

| Karar | Anlam |
|---|---|
| PASS | Adımın otomatik kabul kriterleri ve çıktı kanıtları karşılanıyor. |
| PASS — DEFERRED QA | Otomatik kabul sağlanmış; fiziksel/runtime sınırlama açıkça kaydedilmiş. |
| HOLD | Kritik kanıt/bağımlılık eksik, güvenli ilerleme belirsiz. |
| FAIL | Zorunlu kabul kriteri başarısız veya ciddi kapsam/mimari/veri sorunu var. |

Codex kendi raporunda durum önerebilir; nihai commit onayı teknik değerlendirme sohbetine aittir. Çıktı kısa ama denetlenebilir olmalı: gerçek komut, sonuç, sayılar, önemli değişen dosyalar, testin neyi doğruladığı, çalıştırılmayanlar, risk ve yeniden üretme yolu. Başarı iddiası yalnızca kanıtı kadar geçerlidir.

### Repo içi bağlam ve handoff standardı

SP1'de `AGENTS.md` Daymote'a uyarlanır. İngilizce teknik kararlar `docs/` altında tutulur. Kalıcı `docs/DEFERRED_QA_REGISTER.md` tek QA kaynağıdır; her yeni manuel/donanım belirsizliği burada benzersiz ID, kaynak adım, platform, doğrulanmış kanıt, doğrulanmamış davranış, risk, finalde test koşulu ve beklenen sonuç ile takip edilir. Başarısız otomatik gate için QA kaydı açmak onu PASS yapmaz.

Faz kapanışları `docs/handoffs/SP1_HANDOFF.md`, `SP2_HANDOFF.md`, `SP3_HANDOFF.md` (sonraki part'larda aynı desen) oluşturur. Sonraki fazın ilk promptu önceki handoff'u, AGENTS ve QA register'ı okur, commit ve mevcut diff'i karşılaştırır. Handoff, son adım henüz commit edilmediği için **pre-commit HEAD + çalışma ağacı kapsamını** dürüstçe belirtir; olmayan commit SHA'sı üretmez. Sonraki session gerçek commit'i doğrular. Handoff'lar İngilizce, yoğun ve eyleme dönük olsun; bütün kaynak kodu kopyalanmaz.

### Part 1 teknik yönü

- Mevcut Python 3.12/FastAPI/SQLite, React 19/TS/Vite ve Kotlin/Gradle/Compose modüllerini kaynak pinleriyle koru; sırf yeni proje diye dependency upgrade yapma. Kaynak audit'indeki React 19.3.1, Kotlin 2.2.21, Gradle 8.13 ve diğer sürümler gerçek manifestte tekrar doğrulanır.
- Tek sahibi olan V1: kayıt/asset/revision için sabit owner kapsamı; public signup yok. Tarayıcı session + CSRF; cihazlar için ayrı iptal edilebilir token. Saat capture-only yetkisi hedeflenir. Ürünler arasında ortak servis, veri veya kimlik yok.
- UUID, UTC capture ve receipt zamanlarının ayrımı, idempotent create, tombstone ve orijinalin korunması devralınacak invariant'lar. Gün grubu deterministik; DropI'nin 10 dakika kuralı taşınmaz. Bir başlangıç journal timezone varsayılanı (Europe/Istanbul), değiştirilebilir IANA zone ve capture offset/zone bilgisi; yükleme zamanı gün grubu değildir.
- SQLite metadata, özel kalıcı filesystem asset store (V1 varsayımı; host daha sonra doğrulanır). Orijinal medya dosyası ayrı; base64/SQLite BLOB ile büyük medya taşınmaz. Dosya aktarımında bounded full-file retry; resumable/chunked upload, transcode, Redis ve object store zorunlu değil.
- SP3'te ilk limitler uygulama varsayımı olarak belirlenir, dokümante ve tek kaynaktan uygulanır. Önerilen üst sınırlar: fotoğraf 15 MiB, ses 25 MiB, video 80 MiB; toplam ve cihaz kuyruk kotası ayrıca sınırlı. Hedef cihaz formatlarına göre gerekçeli değişiklik mümkün. Kamera/picker uyumluluğu finale erteleneceğinden format desteği ölçülmüş gibi sunulmaz.
- AI metin editörü Part 3; burada sadece orijinal/revision sınırları. Medya ve AI sağlayıcısı, hosting, kesin app IDs gibi kararlar açıkça kaydedilir; kullanıcı kararı gerektiren dış hizmet açılmaz.

## 4. Adım indeksi

| ID | Başlık | Boyut |
|---|---|---|
| SP1.1 | Source Import | Orta |
| SP1.2 | Product Isolation | Orta–Büyük |
| SP1.3 | Baseline Verification | Orta |
| SP2.1 | Authentication & Access | Orta–Büyük |
| SP2.2 | Memory Data Model | Orta–Büyük |
| SP2.3 | Memory API | Orta–Büyük |
| SP2.4 | Core Integration | Orta–Büyük |
| SP3.1 | Private Media Storage | Orta–Büyük |
| SP3.2 | Upload & Retrieval API | Orta–Büyük |
| SP3.3 | Durable Media Transfer | Orta–Büyük |
| SP3.4 | Media Integrity | Orta–Büyük |

Her adımın altındaki fenced prompt tek başına kopyalanabilir. Faz değişimindeki başlangıç ve kapanış talimatı ilgili promptun içindedir; ayrı prompt veya manuel işlem değildir.

---

## 5. SP1 — Foundation & Product Isolation

Faz çıkışı: ayrı kimlik, bağımsız yapı ve yeniden doğrulanmış baseline.

### SP1.1 — Source Import

**Boyut:** Orta  
**Amaç:** DropI sabit snapshot’ını güvenli, seçici şekilde bağımsız Daymote çalışma ağacına almak; hiçbir eski veri ya da çalışma ortamını taşımamak.

**Codex prompt (English)**

```text
SP1.1 — Source Import

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Establish a safe source-only foundation using LOPIXdev/dropI commit 6b326a4ae2beeabe2a2076abf0aecc4869c60ddb (SF.4). The previous local source path was C:\lopix\dropI, but verify it. Read the two supplied audit/handoff reports if available, and the source's AGENTS.md, manifests, release record and actual tree. Source audit references: backend/main.py, auth.py, storage.py, run.py, backup.py; web/src/{api,records,session,queue,useQueue,captures}.ts and app components; android/{core,native,mobile,wear}, particularly NativeRuntime, QueueDrain, SqliteQueue, ConnectionStore, AndroidSpeech and WatchWorkspace. Verify the exact SHA, source tree and destination identity. Do not use a floating main or silently fetch from an unapproved remote.

Import only reviewed tracked source from that SHA (git archive into a fresh temporary staging directory, or equivalent read-only extraction). Preserve reusable backend, web, Android modules, lockfiles, wrapper, tests and required safe docs, third-party notices and fixtures. Use historic DropI documents as reference, not current Daymote acceptance. Exclude .git history, real env files, DBs/sidecars, queued data, credentials, signing material, private logs/media/screenshots, local config, node_modules, .venv, caches, build/dist and APK/AAB files. Review tracked files too; a tracked file is not automatically safe. Do not copy the newly generated audit file from an uncommitted source tree as if it belonged to the pinned commit; it can be supplied separately as a reference. Avoid transferring product-specific artwork where not needed to compile; if a temporary build dependency remains, flag it for SP1.2.

If the destination is missing, not the intended repo, or has overlapping work that cannot be reconciled safely, HOLD and report the exact issue. Do not initialize/overwrite another repository blindly. If the reviewed source already exists, verify provenance and import only missing agreed files; do not duplicate it. Document provenance, included/excluded paths and license/attribution uncertainties in docs/foundation-import.md. Preserve source ownership and notices; do not assert licensing clearance that you have not established. Create the initial QA register with inherited physical Watch8 sync, post-fix phone speech, physical iPhone/PWA, public TLS/signing and restore limitations as appropriate, distinguishing DropI history from Daymote future QA.

Verification: compare exported tracked paths and selected hashes to the pinned tree, inspect destination diff and ignored/private artifact patterns, validate that the source Git status remains unchanged, and identify any missing build-critical manifests. Do not start inherited services or install inherited APKs before isolation. Report source and destination SHA/status, method, exclusions, file counts, any collisions and unexecuted runtime checks. Acceptance: reviewed source foundation is present in the correct Daymote workspace, source untouched, no known transferred secrets or data, provenance recorded; runtime verification belongs to SP1.3.
```

**Önerilen commit:** `SP1.1 - Import pinned DropI source foundation`

### SP1.2 — Product Isolation

**Boyut:** Orta–Büyük  
**Amaç:** Tüm ürün ve runtime kimliklerini ayrıştırmak; geçici Daymote görünümü ile bağımsız çalıştırma sınırını kurmak.

**Codex prompt (English)**

```text
SP1.2 — Product Isolation

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Make the imported project independently identifiable and runnable without relying on DropI services. Read docs/foundation-import.md, inventory existing identifiers with case-insensitive searches, and preserve the tested behavior during this rename. Use Daymote as the product name and English UI/code/docs. Proposed IDs are dev.lopix.daymote.mobile and dev.lopix.daymote.wear, with matching core/native namespaces; verify local conflicts and document any deviation. No release signing key generation or public deployment.

Rename Gradle root/modules' namespaces and package paths, app IDs and labels, app-specific work names, remote-input keys, Keystore aliases, private files/DB names, diagnostic tags, preferences where applicable. Keep separate mobile and standalone Wear APKs and shared Kotlin libraries. Rename npm package and lockfile metadata consistently, HTML title, manifest name/identity, service-worker cache namespace, IndexedDB, sessionStorage/localStorage keys and fingerprint domain. Use safe temporary neutral Daymote icons if build/install requires them; final visual identity is out of scope. Rename backend API title, config prefixes to DAYMOTE_*, database defaults, cookie and CSRF domain labels, LAN/debug/test/proxy identifiers, scripts and operator docs. Keep /api/v1 compatible for the inherited baseline; do not introduce memory endpoints yet. Explicitly remove or quarantine DropI runtime defaults and production URLs. Do not change text/queue semantics or port SF.1–SF.3 regressions away. Use distinct local ports (choose verified free ports; document rather than assume), an isolated test directory and synthetic credentials. Do not print actual token values. Retain safe loopback/HTTPS restrictions and cleartext only in explicitly disposable debug mode. Update AGENTS.md to express Daymote's English code/UI, step-only/no-commit and deferred manual QA rules. Mark legacy DropI product references as provenance where intentional; remove them from current runtime and UX.

Verification: search runtime paths for leftover DropI identifiers, inspect package/manifest references and environment examples; run targeted static/type/build checks available without starting a real service. Add isolation checks where cheap: independent DB and cookie namespaces, browser store names, app IDs and no inherited production endpoint. If running any test, use temporary data and verify it cannot touch DropI. List intentional historical references separately from remaining runtime coupling. Acceptance: Daymote has independent identity and configuration across surfaces, no live DropI dependency, behavior otherwise unchanged; full baseline gate follows in SP1.3.
```

**Önerilen commit:** `SP1.2 - Isolate Daymote product and runtime identity`

### SP1.3 — Baseline Verification

**Boyut:** Orta  
**Amaç:** Yeni Daymote ortamında eski altyapının davranışını tekrar doğrulamak ve SP1 kapanışını yapmak.

**Codex prompt (English)**

```text
SP1.3 — Baseline Verification

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Verify the imported and isolated baseline before replacing product contracts. Inspect pinned dependency manifests and installed toolchains. Use existing compatible versions and lockfiles; do not upgrade to latest. Source evidence includes Python 3.12, FastAPI/SQLite, React 19.3.1/Vite/TypeScript, JDK 17, Gradle 8.13/Kotlin 2.2.21, Android minSdk 31/target 35. Verify actual versions; distinguish resolved from declared. Use a repo-local virtual environment and npm ci if approved and necessary, preserving lockfile; Gradle wrapper may use its normal dependency cache. If dependency availability/network/SDK blocks a gate, report HOLD with exact missing requirement, not a fabricated pass.

Run the actual repository equivalents of Python unittest discovery (backend/tests), npm test, npm run build and npm run test:browser in web; use disposable API/data and unused loopback ports. Run Gradle :core:test, :native:testDebugUnitTest, :mobile:testDebugUnitTest, :wear:testDebugUnitTest, :mobile:assembleDebug, :wear:assembleDebug and release manifest tasks as supported. Run native instrumentation only on an available explicitly safe emulator, not an owner's physical device; record test target/version. Check merged app IDs, standalone Wear metadata, release cleartext settings and debug artifact paths. No installation on physical devices. Adapt inherited test names/fixtures for renamed identifiers, not behavioral failures. Confirm UUID replay, raw text, original time, tombstones, auth, CSRF, browser shell-only caching, offline queue and SF.3 retry regressions are still tested. If the new baseline differs from reported DropI 50 counted tests, explain the exact reason and counts. Browser smoke should use the actual backend and confirm independent synthetic data; no live endpoints.

Document setup, exact supported commands, toolchain constraints, run/test ports, artifact paths and known environment limitations in current English docs. Record any absent emulator/instrumentation and physical tests in the QA register. Acceptance: critical backend/web/native unit and build gates pass, or honest HOLD if a necessary gate cannot be run; no product feature work or final branding. Optional instrumentation absence may be deferred if sufficient lower-level evidence exists and the risk is explicit. Establish the baseline for SP2 without pretending predecessor results are new results.

Phase closure — within this step, not a separate task: Create docs/handoffs/SP1_HANDOFF.md in English after verification. Include phase/step outcomes, source provenance, actual pre-commit HEAD and final changed-file summary (do not invent the future commit), implemented architecture and source paths/symbols, contracts/config and safe run commands, executed test evidence and failures/skips, inherited and new deferred QA IDs, decisions/known limitations, dependencies and precise entry conditions for the next phase. Update docs/DEFERRED_QA_REGISTER.md cumulatively. Record any unresolved gate honestly; a handoff is not a release certificate.
```

**Önerilen commit:** `SP1.3 - Verify isolated foundation baseline`

---

## 6. SP2 — Memory Core & Backend

Faz çıkışı: tek sahipli özel anı servisi, metin dikey akışı ve kalıcı sözleşmeler.

### SP2.1 — Authentication & Access

**Boyut:** Orta–Büyük  
**Amaç:** Tek kullanıcı için güvenli, ayrı ayrı iptal edilebilir cihaz erişimini kurmak; ilerideki özel medya erişimine temel oluşturmak.

**Codex prompt (English)**

```text
SP2.1 — Authentication & Access

Phase initialization: Read Daymote AGENTS.md, the current plan (if present), docs/DEFERRED_QA_REGISTER.md and docs/handoffs/SP1_HANDOFF.md. Verify the prior phase's recorded pre-commit HEAD and scope against the actual committed tree, review open risks and contracts, and carry them forward. If an essential prior gate is unresolved, report HOLD rather than guessing or redoing work. Do not alter the prior handoff just to hide a discrepancy.

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Adapt the isolated authentication foundation for one private owner, not a public multi-user SaaS. Read backend/auth.py, storage.py, existing auth tests, web session/API modules and Kotlin ConnectionStore/CaptureApi. Keep strong owner credential validation, opaque expiring server sessions, constant-time comparisons, exact origin/CSRF, Secure/HttpOnly/SameSite cookies, no-store private responses and normal TLS. Retain explicit debug-only loopback/LAN constraints. Preserve the browser session behavior while making its pending scope depend on stable owner identity and destination rather than a rotating raw secret; never allow old queues to upload to a different owner/destination automatically.

Introduce a stable internal owner identity and independently revocable device credentials with least privilege. Use a minimal local administrator/CLI provisioning and revocation flow (no public signup, no cloud, no pairing service). Generate high-entropy tokens, return them only through the explicit local provisioning action, store only secure digests server-side, never commit or log values. Distinguish capture-only Wear/Shortcut credentials from phone access to the owner's allowed capture/read/edit operations. Define clear permissions for metadata, revisions and future assets, including scope checks for each route; do not allow capture-only tokens to enumerate the archive or download existing media. Device re-enrollment and secret rotation must keep stable destination/owner scopes without silently rebinding someone else's data. Preserve Android Keystore storage. Update client auth error and provisioning compatibility as needed; keep inherited capture endpoints temporarily as a bounded bridge until SP2.3, explicitly protected and not part of the final API. Keep migrations for existing isolated synthetic databases deterministic or fail safely; no production DropI data is migrated.

Write docs/auth-contract.md with session lifecycle, device scopes, revocation, supported commands and future media authorization. Add automated checks for login/logout, CSRF/origin, invalid/expired/revoked token, capture-only read/edit denial, owner scope, session invalidation, credential rotation and safe logs. Use negative tests that exercise actual route permissions, not only a helper. Verify Kotlin/web credential handling with targeted tests. Acceptance: independent revocable access works, all existing private routes are protected, unauthorized operations fail without exposing contents, and any compatibility path has a documented removal point. No final security certification or new identity framework.
```

**Önerilen commit:** `SP2.1 - Establish private owner and scoped device access`

### SP2.2 — Memory Data Model

**Boyut:** Orta–Büyük  
**Amaç:** Anı, orijinal içerik, medya referansları ve düzenleme revizyonlarının kalıcı veri sözleşmesini tasarlamak ve uygulamak.

**Codex prompt (English)**

```text
SP2.2 — Memory Data Model

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Replace the text-only product domain at the persistence/contract level, preserving the predecessor's transaction, UTC, UUID and replay principles. Review backend/storage.py and backup.py, original Capture DTOs and tests; inspect the SP2.1 owner model. Implement a small explicit SQLite schema with versioned migrations and foreign keys/constraints enabled on every connection. Use a stable client-generated memory UUID scoped to owner, immutable original text or transcript (optional for media-only entries), capture method/source, captured_at UTC, first received_at UTC, capture offset/zone when known, and stable initial creation fingerprint. Do not store dummy text for media-only memories. Distinguish original audio reference, optional transcript, and user note; never equate a transcript with recorded audio. Decide and document how completed multi-round dictation preserves all accepted segments; UI adapters will follow later.

Design attachment metadata with stable client asset ID, parent memory/owner relationship, kind, display filename only, validated MIME, size, integrity digest, private storage key and lifecycle state. Allow multiple attachments in schema without requiring a complex multi-attachment UI in V1. No file bytes or upload endpoints yet. Define original content as immutable until explicit deletion; separate manual/AI proposal/accepted revisions with provenance, source revision or input version, creation time and optimistic version checks. AI calls and refined UI are out of scope. Define scoped tombstones and deletion semantics so stale creates cannot resurrect deleted data. Ensure empty media placeholders cannot be confused with completed records; define the pending/ready visibility rules for SP3.

Choose a simple deterministic journal-day contract: default Europe/Istanbul (configurable valid IANA zone); compute day queries from captured_at in the selected journal zone, preserve capture offset/zone separately, never group by received_at. Distinguish imported file capture time from upload time; V1 defaults to the time of capture/import action, with original media metadata separate, not silently trusted as timeline time. Use chronological ascending order inside a day with stable UUID tie-break; bounded cursor/page reads and suitable indexes. Specify timezone travel, DST, late/offline capture and clock skew behavior. Keep old capture storage isolated only while the bridge is necessary; do not migrate actual DropI data. Define safe upgrades of Daymote synthetic dev data and unsupported-schema errors; never auto-drop an unknown DB.

Write docs/memory-contract.md with schema, field types/nullability, lifecycle/ownership, revision and day/query rules, old bridge retirement and planned API compatibility. Add storage-level tests for exact original preservation, UTC offset normalization, same-ID replay and conflict, owner isolation, scoped tombstone, schema initialization/reopen/migration, media-only metadata, revision conflict and day boundary/DST/order/query limits. Use real temporary SQLite. Acceptance: domain and storage invariants are executable and documented, no legacy single-text assumption leaks into the new model; full routes/client integration follows.
```

**Önerilen commit:** `SP2.2 - Implement owner scoped memory and revision model`

### SP2.3 — Memory API

**Boyut:** Orta–Büyük  
**Amaç:** Anı oluşturma ve okuma, gün bazlı sorgu, düzenleme ve silme işlemleri için tutarlı backend API kurmak.

**Codex prompt (English)**

```text
SP2.3 — Memory API

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Implement the Daymote memory HTTP API over the approved SP2.2 schema and SP2.1 access boundary. Use /api/v1/memories as the canonical resource unless the documented contract requires a justified alternative. Provide create, item read, bounded daily/date-range list with stable pagination, revision read/write and explicit delete. Define typed request/response DTOs, exact status/error codes, UTC wire format, owner-scoped access and validation. Keep /health liveness; add a minimal non-sensitive readiness check if needed. Preserve redacted validation and no-store responses. Text create must return stable ID and capture/receipt times; identical replay returns current authorized representation without mutating originals or accepted edits; different initial payload conflicts; deleted IDs never resurrect. Capture-only creation returns only the minimum acknowledgement needed and cannot be used to read existing private content (including through replay/conflict paths). Define a minimal typed acknowledgement so that authorized capture clients can validate it without retrieving the archive.

For media-only entries, establish an explicit pending manifest contract with declared attachment identities and intended types; no binary transfer or ready claim yet. If pending creation is not exposed until SP3, implement internal state/DTO readiness and document the exact deferred route extension; do not create unusable empty memories. Keep attachment/revision fields coherent with SP2.2. Manual edit/revision must be separate from original and use an expected version or equivalent stale-write check; no AI implementation. Delete is idempotent and scoped; coordinate future file cleanup via the agreed domain contract. Retire predecessor /captures from the final product API and remove unsafe legacy paths; if temporary client migration requires a bridge, keep it test-only or explicitly gated, protected and scheduled for removal in SP2.4. Do not keep two production sources of truth.

Write/update docs/api.md for Daymote with example synthetic requests/responses, permission matrix, error taxonomy, bounds and retry semantics. Add real FastAPI/SQLite integration tests for text create/read/list/edit/delete, lost-response replay, conflicting create, deleted ID, pagination/timestamp/day-boundary, invalid Unicode/body/IDs, version conflict, unauthorized and capture-only behavior. Ensure old regression assertions are ported meaningfully, not simply deleted. Acceptance: documented memory API passes positive and negative integration tests, preserves raw content and chronological semantics, and clients can adopt a single explicit contract.
```

**Önerilen commit:** `SP2.3 - Implement Daymote memory API and access checks`

### SP2.4 — Core Integration

**Boyut:** Orta–Büyük  
**Amaç:** Web ve ortak Kotlin istemcilerini yeni API’ye bağlamak; metin kaydı için gerçek uçtan uca akışı ve faz kapanışını sağlamak.

**Codex prompt (English)**

```text
SP2.4 — Core Integration

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Integrate the approved Daymote memory API into web and shared Kotlin transport. Review web/src/api.ts, records.ts, session.ts, queue.ts, useQueue.ts and the existing workspace components; Android core Capture/CaptureApi, native ConnectionStore, SqliteQueue, QueueDrain, NativeRuntime, mobile and Wear workspace call sites. Adapt wire DTOs, validation, immutable draft identity and acknowledgement checks, stable owner/destination queue scoping, safe retries and auth recovery. Preserve SF.1 speech lifecycle, SF.2 bounded GET retry and clipboard invariants, SF.3 manual retry replacement behavior where applicable; avoid redesigning those mechanisms without need. Make source labels and capture methods explicit and retain complete accepted transcript segments where the product contract requires it. Queue migration must never silently lose or cross-route pending content; for incompatible old synthetic DropI-contract rows, define an explicit isolated reset/recovery path and test it. Do not touch DropI user data.

Provide a minimal real web text capture and day timeline slice using the new endpoints, with honest pending/synced/error states. Maintain compilable mobile/Wear shells with new shared models and text/dictation transport, not a final native UX. Remove any remaining production legacy /captures bridge and stale runtime references. Keep one authoritative memory service and original versus revision boundary. No media UI, AI, final branding or new device tests. Ensure one synthetic entry created by web is visible through an authorized independent client, and capture-only device creation can appear in the owner's day timeline without exposing the archive to that device. If cross-client live loopback is feasible use real HTTP; otherwise distinguish contract fixtures from live integration and identify the missing proof.

Run backend regression, web unit/type/build and Chromium disposable integration, Kotlin core/native/mobile/Wear unit tests and relevant debug builds. Cover offline text queue persistence/reopen, lost acknowledgement, retry/idempotency, auth pause/revocation, stale revision, cross-scope isolation, UTC/day grouping and exact raw preservation. Run safe emulator tests if available; no physical test. Write current wire/client contract docs and migration notes. Acceptance: actual backend and web text vertical slice work, Kotlin clients compile and pass targeted contract/outbox tests, legacy routes are retired, source-of-truth/identity invariants hold. Phase handoff must give SP3 the exact attachment metadata and pending-state design, relevant file map and open decisions.

Phase closure — within this step, not a separate task: Create docs/handoffs/SP2_HANDOFF.md in English after verification. Include phase/step outcomes, source provenance, actual pre-commit HEAD and final changed-file summary (do not invent the future commit), implemented architecture and source paths/symbols, contracts/config and safe run commands, executed test evidence and failures/skips, inherited and new deferred QA IDs, decisions/known limitations, dependencies and precise entry conditions for the next phase. Update docs/DEFERRED_QA_REGISTER.md cumulatively. Record any unresolved gate honestly; a handoff is not a release certificate.
```

**Önerilen commit:** `SP2.4 - Integrate memory contract across capture clients`

---

## 7. SP3 — Multimedia Infrastructure

Faz çıkışı: gerçek özel medya saklama ve aktarım katmanı; Part 2 capture UI için hazır.

### SP3.1 — Private Media Storage

**Boyut:** Orta–Büyük  
**Amaç:** Özel filesystem medya alanını ve attachment yaşam döngüsünü, sunucuya henüz upload edilmeden önce güvenli ve test edilebilir hale getirmek.

**Codex prompt (English)**

```text
SP3.1 — Private Media Storage

Phase initialization: Read Daymote AGENTS.md, the current plan (if present), docs/DEFERRED_QA_REGISTER.md and docs/handoffs/SP2_HANDOFF.md. Verify the prior phase's recorded pre-commit HEAD and scope against the actual committed tree, review open risks and contracts, and carry them forward. If an essential prior gate is unresolved, report HOLD rather than guessing or redoing work. Do not alter the prior handoff just to hide a discrepancy.

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Build the server-side private media storage foundation against the SP2 memory/attachment contract. Use a configurable persistent private filesystem root separate from web/dist and public routes, with metadata in SQLite. Do not introduce object storage, transcoding, background service infrastructure or binary database blobs. Use opaque server-generated storage paths, safe path resolution and symlink/path traversal protection, private permissions where supported, separate staging and final directories on the same filesystem where practical. Treat filenames as display metadata only. Verify configuration refuses unsafe roots and never defaults to DropI paths or public assets.

Implement an explicit, recoverable attachment lifecycle (e.g. declared/pending, staging, ready, failed/deleting) coordinated with database transactions. SQLite and filesystem writes cannot be atomically committed together: specify crash windows, atomic promotion, reconciliation and deletion/tombstone rules. Use stable asset IDs, owner and parent memory checks, byte count and SHA-256 integrity, and define how repeated identical content for the same ID differs from conflicting content. Preserve exact original bytes; derivatives are out of scope. Define server limits in one documented config/policy: suggested photo 15 MiB, audio 25 MiB, video 80 MiB, plus finite per-memory attachment count and total byte limits; choose a conservative configurable total storage/staging quota. Choose a small format allowlist covering likely JPEG/PNG/WebP, MP4/WebM and common audio containers/codecs where verifiable, explicitly record unsupported HEIC/HEVC or other formats and actual browser/device compatibility as unverified. Do not claim container signature validation proves codec playback or full media safety. Use a trustworthy bounded type/signature check, reject mismatches and dangerous types (e.g. executable/SVG/HTML). Avoid full-file buffering. Do not silently convert or strip originals; do not expose sensitive EXIF or location metadata in logs or generic responses.

Write docs/media-contract.md with storage layout (logical, not actual private paths), lifecycle transitions, integrity, limits, quota, cleanup and error rules. Add real temporary filesystem/SQLite tests for safe paths, owner scoping, stage/promotion, size/type validation primitives, integrity mismatch, duplicate/conflict, disk/write failure simulation, cleanup and recovery. No public media endpoint or client capture yet. Acceptance: storage service preserves original bytes and can recover safely from defined incomplete states; pending assets are not exposed as ready; no unsafe paths or unbounded writes.
```

**Önerilen commit:** `SP3.1 - Create private media storage and attachment lifecycle`

### SP3.2 — Upload & Retrieval API

**Boyut:** Orta–Büyük  
**Amaç:** Fotoğraf, ses ve video için gerçek binary upload, güvenli retrieval ve playback uyumlu API geliştirmek.

**Codex prompt (English)**

```text
SP3.2 — Upload & Retrieval API

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Implement authenticated binary attachment transfer using SP3.1 private storage and SP2 memory contract. Choose one simple documented HTTP flow: declare memory and expected asset IDs/metadata, upload each file through a bounded streaming endpoint keyed by stable memory/asset ID, finalize when all required assets have been verified. Prefer raw binary PUT or bounded multipart if justified; do not use base64 JSON. Keep small JSON body limits separate from media streaming limits and enforce actual bytes even for absent/misleading Content-Length. Configure proxy/runtime limits and deadlines consistently for future deployment, without deploying. Stream to private staging, validate type, size and digest, promote safely, and persist durable metadata before acknowledgement. An incomplete memory remains explicitly pending/failed; only ready assets are retrievable. A lost response can be replayed safely with identical bytes/IDs, and different payloads conflict. Serialize or safely coordinate concurrent uploads for the same ID and reject stale upload after deletion; no accidental resurrection. If a client checksum is unavailable, server-computed digest plus documented receipt verification must still give an honest integrity contract; never accept unverified claimed bytes as synced.

Provide authorized metadata and read/download endpoints suitable for web/mobile playback. Check owner/memory/asset permissions on every path and request, including Range and HEAD if supported; never return public file URLs or internal paths. Implement appropriate Content-Type, safe Content-Disposition, no-store and nosniff; support bounded single-byte-range requests for audio/video (206, valid Content-Range, 416 on invalid/unsatisfiable range) or a framework mechanism with tested semantics. No anonymous access or cross-owner leakage. Capture-only tokens can upload/finalize their own authorized pending capture and receive minimal receipt/status; they cannot fetch archive bytes or use arbitrary known UUIDs to mutate existing unrelated assets. Document how token/device ownership of pending uploads is enforced, including re-enrollment and revocation. Add cancellation/delete integration with metadata tombstones and safe staged/final cleanup; leave no false ready row if file promotion fails.

Add real HTTP/SQLite/filesystem tests using small synthetic valid media fixtures, verifying original bytes, authorization failures for read/write/range, type and size mismatch, missing/malformed metadata, incomplete stage, duplicate/conflicting upload, lost ack, finalization, deletion during pending upload and retrieval after delete. Include streaming enforcement and bounded-range tests. Verify actual API behavior rather than mocks only. Update API/media docs with exact routes/DTOs, header rules, error codes, receipt and finalization invariants. Acceptance: photo/audio/video bytes round-trip privately, ready state requires verified durable storage, replay is safe, unauthorized media access is denied. Client media capture and playback UI remain SP4/SP5.
```

**Önerilen commit:** `SP3.2 - Implement authenticated media upload and retrieval`

### SP3.3 — Durable Media Transfer

**Boyut:** Orta–Büyük  
**Amaç:** Web ve ortak native transfer altyapısını medya dosyalarını kaybetmeden sıraya alabilecek, ilerleme ve güvenli retry sağlayabilecek hale getirmek.

**Codex prompt (English)**

```text
SP3.3 — Durable Media Transfer

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Extend the existing web IndexedDB and Android shared native outbox/WorkManager patterns to handle attachment jobs without putting file bytes in JSON rows. Read the existing queue and scheduling code, SP3.2 routes and receipt contract. Preserve stable client memory and asset IDs, exact capture timestamp, owner/destination scope, commit-before-accept and validated acknowledgement. Define per-memory and per-asset states (local saved/pending, uploading, retryable failure, terminal/blocked, finalized/synced) and expose a small transport-facing state/progress interface for SP4/SP5. A partial upload or HTTP success with invalid receipt must not be represented as synced. Only remove a local original after verified durable acknowledgement/finalization, or explicit safe discard. Keep a recoverable state if client process dies between server success and local commit.

Native: persist selected/recorded bytes in app-private durable storage or a verified durable reference; never rely only on expiring picker URIs. Add versioned queue metadata, transaction-safe state transitions, bounded jobs, safe cleanup and per-item progress, retry/error classification, cancellation and network constraint. Reuse WorkManager and SF.3 unique retry behavior, keep auth-blocked content recoverable, avoid starvation of small text jobs behind a large failing video. Stream files with appropriate media-specific timeout and cancellation; avoid loading entire video into memory. Shared native module can accept test file inputs; camera, audio recorder and gallery UI are SP4.

Web: use IndexedDB durable Blob/file staging with transactional metadata and explicit quota/eviction limitations, bounded size and queue concurrency. Do not rely on service-worker background sync or promise delivery after closing the browser. Use foreground resume/retry on supported triggers and an upload mechanism with actual byte progress where available (e.g. XHR with CSRF/auth handling); report indeterminate progress honestly if unavailable. Keep private media outside public shell cache. Handle denied storage, lost tab/session, auth changes, offline restart, retry and explicit discard without false success. Provide transport APIs for file input/clipboard/camera integration later, not final capture screens. Full-file restart is sufficient for bounded V1 uploads; do not implement chunked/resumable protocol unless a specific blocker is demonstrated and approved.

Implement automated tests for state transitions, persisted local file/blob and queue recovery, same-ID retry, lost acknowledgement/finalization, network interruption, disk/quota errors, auth pause, cancellation and cross-scope safety. Native tests use JVM/temporary file fixtures and safe available emulator instrumentation; browser integration uses actual disposable server and synthetic file blobs where possible. Use real transfer paths for at least one web and one Kotlin HTTP contract test (clearly distinguish a mock endpoint from real end-to-end). Run relevant builds/type checks. Document platform-specific limits and remaining physical compatibility/OS scheduler behavior. Acceptance: reliable reusable transfer layer exists on both platforms with validated receipts and bounded resource use, UI can consume states in Part 2; no physical capture claim.
```

**Önerilen commit:** `SP3.3 - Extend native and web durable media transfer`

### SP3.4 — Media Integrity

**Boyut:** Orta–Büyük  
**Amaç:** Medya aktarımı ve depolamasındaki hata senaryolarını kapatmak, yedekleme/geri yükleme temelini doğrulamak ve Part 2 için net handoff bırakmak.

**Codex prompt (English)**

```text
SP3.4 — Media Integrity

Operating rules — mandatory for this step and every SP1–SP7 session:
- Work only in the intended Daymote repository; inspect HEAD, branch, status, existing instructions and relevant code before edits. Preserve pre-existing user changes. Never edit DropI, reuse its live credentials/data, stage, commit, push, tag, deploy or create external resources. Stop after this step; the owner commits after separate review.
- No manual/physical device or interactive user testing during SP1–SP7. Do not ask the owner to install APKs, click through screens or attach devices. Use isolated synthetic fixtures, automated tests, headless browser and already available explicitly safe emulators where applicable. Never target real personal data or a running DropI service. Do not install new global tools or change machine settings without authorization.
- Keep scope bounded, reuse verified patterns, avoid broad refactors and unnecessary dependencies. Do not silently weaken existing checks. Update English technical docs and the persistent deferred QA register for new limitations. Physical checks remain pending until finalization; automated failures and data-loss/security blockers are not deferred QA.
- Return a compact evidence report: step ID and suggested status (PASS / PASS — DEFERRED QA / HOLD / FAIL); pre-step HEAD and repository status; implementation decisions and important changed paths; exact commands and exit outcomes/test counts; concrete positive and negative behavior tested; skipped checks and why; regressions/risks and deferred QA IDs; final diff/status and next-step readiness. Distinguish executed tests, inspected code, mocks, emulator and unverified hardware. Do not claim an unrun check passed. Never print secrets or personal content.

Consolidate and verify the complete SP3 media foundation, not a new capture UI. Review failure windows across metadata, staging, final file promotion, acknowledgement, queue deletion and memory tombstone. Add narrowly scoped fixes where evidence shows a flaw. Ensure reconcile/cleanup is idempotent, owner-safe and does not race active uploads or delete valid originals. Establish a bounded cleanup policy for stale incomplete staging and orphan files; document how pending local files survive or are explicitly discarded. Test interrupted upload and retry, process/restart reconciliation, lost acknowledgement, duplicate and conflicting IDs, deletion before/during/after upload, missing/corrupt final bytes, low disk/quota, denied/revoked credentials, range access, and text transfer fairness. Use deterministic failure injection at relevant boundaries instead of relying on manual verification. No claims of guaranteed OS background delivery or indefinite storage durability.

Extend backend backup.py/runbook into a simple coordinated metadata+asset backup and restore approach suitable for a single private owner. Prefer a documented short quiesced/maintenance snapshot with verified consistency over a complex live backup system. Include only authorized private store contents, use a fresh destination, validate SQLite and asset manifest/digests, and test restore into an isolated temporary location; never overwrite an active database/store or expose backups publicly. Document deletion/retention limits (backup may retain old data), operator commands, storage quota and actual host policy still open. A backup without a tested matching asset set is not a complete Daymote backup. No scheduled cloud backups or production deployment.

Execute the relevant cumulative backend, web and native test suites and builds from SP1–SP3 (including Chromium and safe emulator where available). Add a reproducible synthetic end-to-end scenario: create text and media-only memories, stream at least one valid photo/audio/video fixture, interrupt/retry an upload, finalize, fetch original bytes privately and verify digest, show day ordering and one record per ID, then delete and confirm access denial. Exercise two independently scoped clients where feasible. Validate no original mutation, no public media/cache exposure and no false synced feedback. If a required automated gate fails, fix within scope or HOLD; missing hardware goes into deferred QA only. Provide an explicit Part 2 integration contract: exact API routes/auth/scopes, attachment limits/formats, storage state machine, client transport interfaces and source paths, capture timestamp semantics, error/status mapping and test fixtures. Identify Android camera/recorder/picker, browser camera/mic/clipboard, actual codec playback, device offline behavior and Wear physical delivery as deferred runtime checks, not blockers by themselves. Acceptance: Part 1 infrastructure is demonstrably usable from code, negative tests and integrity/restore checks pass, no critical unresolved data-loss/security issue, and Part 2 can build its UI/capture on stable contracts.

Phase closure — within this step, not a separate task: Create docs/handoffs/SP3_HANDOFF.md in English after verification. Include phase/step outcomes, source provenance, actual pre-commit HEAD and final changed-file summary (do not invent the future commit), implemented architecture and source paths/symbols, contracts/config and safe run commands, executed test evidence and failures/skips, inherited and new deferred QA IDs, decisions/known limitations, dependencies and precise entry conditions for the next phase. Update docs/DEFERRED_QA_REGISTER.md cumulatively. Record any unresolved gate honestly; a handoff is not a release certificate.
```

**Önerilen commit:** `SP3.4 - Verify media integrity and close core infrastructure`

---

## 8. Part 1 kapanış kapısı

Bu bölüm ek bir Codex adımı değildir. SP3.4 çıktısını değerlendirirken aşağıdaki koşullar aranır:

| Kapı | Beklenen kanıt |
|---|---|
| Kaynak ve izolasyon | Sabit SHA/provenance, ayrı repo ve runtime; DropI veri/secret yok |
| Baseline | Daymote ortamında gerçek komutlar ve sonuçlar, kritik build/test PASS |
| Anı çekirdeği | Yetkilendirilmiş metin akışı, gün bazlı sorgu, orijinal/revizyon ayrımı, idempotency |
| Medya | Özel byte transferi, doğrulanmış receipt, retry ve silme, boyut/tür sınırları |
| Güvenilirlik | Sentetik hata senaryoları, DB/file tutarlılığı, lokal orijinal korunması, restore testi |
| Handoff | SP1/SP2/SP3 handoff, güncel Deferred QA Register, API/media/auth docs |

SP3.4 onaylanıp manuel commit alındığında Part 2 / SP4.1 için yeni session açılır. SP4.1 `docs/handoffs/SP3_HANDOFF.md`, `AGENTS.md` ve `docs/DEFERRED_QA_REGISTER.md` ile başlar. Bu aşamada native kamera/galeri/recorder ve web capture ekranları henüz tamamlanmış sayılmaz. AI, final görsel kimlik ve release de sonraki part'ların işidir. Manuel fiziksel QA SP7 sonrasına kadar ertelenir; varsa kritik otomatik hatalar önce giderilir.

**Planlama notu:** Tek sahipli erişim, cihaz scope'ları, private filesystem, varsayılan timezone, medya boyut önerileri ve backup yöntemi bu planın pragmatik V1 tasarım varsayımlarıdır; Codex kaynak ve ortam kanıtına göre gerekçeli uyarlama önerebilir, sözleşme değişikliklerini sessizce yapamaz. Kaynak kodu burada yeniden çalıştırılmamıştır. Hosting, AI sağlayıcısı, gerçek fiziksel platform uyumluluğu ve kamuya açık yayın doğrulaması henüz kesinleşmiş değildir.
