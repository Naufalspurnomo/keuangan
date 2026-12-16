# Hollawall Presensi — Operations

## Boundary

`/absen/presensi/` is a production-oriented attendance workflow without full employee accounts. Employees authenticate with a unique employee code and a PIN whose hash lives only in the private hosting config. Camera/GPS still do not provide hardware attestation, so records require operational review before payroll disputes.

Each accepted Check-in/Check-out is durable before WhatsApp delivery starts. The private JPEG and coordinates appear in the admin dashboard. A bounded outbox sends the same JPEG to the configured WhatsApp group. Delivery failures never remove the attendance record; the dashboard exposes `Menunggu`, `Terkirim`, `Gagal`, or `Perlu dicek` with attempt count.

Location is evidence, not a project geofence. The server preserves the device coordinates and horizontal GPS accuracy. WhatsApp always includes a Google Maps link plus an explicit `Akurasi GPS: ±N m` label. The system does not infer that `±N m` means distance from a project site and does not reject attendance based on a project radius.

## Selfie processing and storage

The phone mirrors the camera preview, scales the long edge to at most 1,280 pixels, and encodes JPEG at quality 0.86. If that exceeds 2.5 MB, it retries at 1,024 pixels/0.78 and then 960 pixels/0.72. It refuses the upload if it still cannot produce a JPEG under that limit. The server independently checks MIME bytes and image dimensions, rejects unusable/dark images, decodes with GD, resizes to at most 1,280 pixels, and re-encodes JPEG at quality 85. That server re-encode removes source metadata such as EXIF; the stored image is the normalized JPEG, not the original camera file. The normalized result is capped at 3 MiB.

Each accepted Check-in and Check-out creates one normalized JPEG, capped at 250,000 bytes (250 KB). The browser reduces size before upload and the server enforces the saved size independently. Older clients can still submit larger input within the existing upload limit; the original is not retained. The private files are stored under `/home/<hosting-user>/.hollawall-presensi/photos`, outside `public_html`; the directory is owner-only (`0700`) and photo files are owner-only (`0600`). Event metadata is written separately to `events.json` (`0600`). The admin API returns metadata and a same-origin photo URL; the authenticated photo endpoint reads the private file with `Cache-Control: private, no-store`. The image is not embedded in the dashboard bundle or the finance database. WhatsApp delivery sends a second copy to the configured group, which has its own retention and access controls.

Budget the cPanel account before choosing a retention period. For completed sessions with a successful daily purge, estimate steady-state photo storage as `photo events per day × 3 MiB × retention days`, before event metadata, filesystem overhead, and backups. For example, 20 employees doing two project visits each day could produce up to 80 photos/day; at the file cap for 90 days that steady-state estimate is about 21.1 GiB of private photos. This is not a hard upper bound: open check-ins are deliberately preserved until checkout, so forgotten check-outs and missed purge runs can retain photos beyond 90 days. Measure real daily event counts and representative JPEG sizes, include a reserve for unresolved open sessions, and budget local backup staging separately. Keep retained encrypted archives off the same cPanel quota unless their additional space has been measured. WhatsApp media is another separately retained copy. The application limits each file; it does not enforce a total directory quota or monitor the hosting account's remaining disk allocation. Configure quota headroom and an external disk-usage alert. A full disk must fail the submission visibly; it must never be treated as a saved attendance event.

Human-readable locality is optional. With `PRESENSI_GEOCODER_PROVIDER=nominatim`, the backend sends coordinates rounded to three decimal places (roughly 100 m) to the configured HTTPS Nominatim endpoint solely to obtain a short label such as `Tunjungan, Surabaya, Jawa Timur`. It never sends employee, project, event, photo, or exact six-decimal coordinates to the geocoder. PostgreSQL stores only the coarse location key, result label/outcome, and expiry; a shared limiter, positive cache, negative cache, and 429 backoff prevent per-process request bursts. WhatsApp attributes successful labels to `© OpenStreetMap contributors`. Set `PRESENSI_GEOCODER_PROVIDER=disabled` to prevent third-party lookup; coordinates and Maps remain available. If lookup, provider, schema, or PostgreSQL is unavailable, WhatsApp delivery continues with exact coordinates and Maps without a locality label.

## Selfie size and quality

Each new check-in and check-out has its own JPEG of at most 250,000 bytes (250 KB). A complete pair therefore uses at most 500,000 bytes for the two private photos. For example, 80 new photos per day use at most 20 MB per day before metadata, filesystem overhead, backups and WhatsApp copies. Existing photos stay as stored.

The browser captures one frame, preserves its aspect ratio and tries JPEG profiles from 1,280 pixels down to 640 pixels on the long edge. It stops at the first result within the byte limit. If no profile fits, the worker can retake the selfie without submitting the event.

PHP still accepts input up to 3 MiB from older clients. It checks image type, dimensions and brightness, then independently resizes and re-encodes the image without camera metadata. Only a complete JPEG within the 250,000-byte limit can be saved. A failed check-out leaves the check-in open for another attempt.

## Private configuration

1. Copy `docs/PRESENSI_CONFIG.example.php` outside `public_html` as `.hollawall-presensi.php`.
2. Generate a distinct PIN hash for every employee using `password_hash`; never store plaintext PINs.
3. Generate a random `outbox_shared_secret` of at least 32 characters.
4. Set `delivery_trigger_url` to the backend HTTPS endpoint `/internal/presensi/deliver`.
5. Set `project_catalog_url` to the backend HTTPS endpoint `/internal/presensi/projects`; PostgreSQL projects with status `active` are the only check-in options.
6. Keep employee IDs, codes, and names unique.
7. Set owner-only mode `0600`. Private data/session directories use `0700`.

Missing, malformed, duplicate, symlinked, wrong-owner, or wrong-mode configuration fails closed.

## Backend worker environment

Configure the Koyeb service with owner-scoped secrets:

- `PRESENSI_OUTBOX_BASE_URL=https://hollawall.com/absen/api`
- `PRESENSI_OUTBOX_SHARED_SECRET=<same private shared secret>`
- `PRESENSI_WHATSAPP_GROUP_JID=<exact Presensi group JID ending @g.us>`
- existing `WUZAPI_DOMAIN` and `WUZAPI_TOKEN`
- `PRESENSI_GEOCODER_PROVIDER=nominatim` for coarse optional locality labels, or `disabled`
- optional replacement `PRESENSI_GEOCODER_URL=<plain HTTPS reverse endpoint>`

The authenticated catalog endpoint reads the same PostgreSQL project authority used by `/admin`. A project appears for check-in only while its canonical status is `active`. If the catalog or PostgreSQL is unavailable, check-in fails closed rather than falling back to a stale file list. An already-open attendance pair may still check out after its project closes so no employee remains stranded.

The employee submission calls the internal trigger once. The worker claims one event with a lease, validates the JPEG, sends `/chat/send/image` with event ID as stable provider ID, then ACKs `sent`, `failed`, or `unknown`. Ambiguous transport/provider outcomes become `unknown` and are not blindly retried because the group may already have received the photo.

Manual bounded recovery:

```bash
python presensi_delivery_worker.py --max-items 5
```

Do not run another daemon. A periodic scheduler may execute that same bounded command to recover `failed` events after backoff.

## Build and verification

```bash
python3 scripts/build_rumahweb_presensi_release.py
python3 scripts/build_rumahweb_admin_release.py
for f in deploy/rumahweb-presensi/api/*.php deploy/rumahweb-presensi/presensi/*.php deploy/rumahweb-presensi/bin/*.php; do php -l "$f"; done
python -m pytest -q tests/presensi_delivery_worker_test.py tests/presensi_integration_test.py tests/presensi_release_test.py tests/presensi_deploy_test.py
npm --prefix dashboard test -- --run
npm --prefix dashboard run build
npm --prefix dashboard audit
```

Release payloads:

- `artifacts/rumahweb-presensi-release/absen` → `public_html/absen`
- `artifacts/rumahweb-admin-release/admin` → `public_html/admin`

Runtime config, sessions, events, photos, PIN hashes, secrets, JIDs, and provider credentials are excluded.

## Atomic deployment

The claim-v1 transition is mixed-version safe: a new worker sends legacy claims without coordinates using the explicit `Lokasi: tidak tersedia pada data lama` fallback, while an old worker ignores additive coordinate fields. Deploy the coupled Rumahweb admin/absen producer first when operating manually, verify its release identity, then deploy the backend consumer and require `/api/health/release` to show the reviewed commit. The automated release must preserve equivalent compatibility and exact revision readback.

Deploy the coupled Rumahweb pair with:

```bash
python scripts/deploy_rumahweb_presensi_atomic.py \
  --admin-release artifacts/rumahweb-admin-release/admin \
  --absen-release artifacts/rumahweb-presensi-release/absen \
  --tag <commit> --evidence <private-evidence-path>/deploy.json
```

The deployer stages and byte-verifies both paths, activates them together, and restores both previous paths on failure. Preserve `.hollawall-presensi`, `.hollawall-presensi.php`, and session directories.

## Live acceptance

- Anonymous bootstrap exposes no employee list or projects.
- Wrong code/PIN returns one generic error; repeated failures lock briefly.
- Valid code/PIN rotates the session and reveals only the authenticated employee plus active projects.
- The attendance screen has project selection only; no employee dropdown.
- Camera/GPS denial keeps submit disabled.
- A Check-in writes one event and private JPEG; duplicate Check-in returns 409.
- Check-out requires the same project and closes the pair.
- Anonymous admin data/photo endpoints return 401.
- Authenticated dashboard shows both private photos, coordinates, and WhatsApp delivery status.
- The configured WhatsApp Presensi group receives the same photo with employee, action, project, time, short location when available, coordinates-backed Google Maps link, and explicit GPS accuracy.
- Provider ambiguity creates `unknown`, never duplicate auto-send.
- Public artifact hashes match the candidate manifest; desktop and mobile have no overflow, failed requests, or console errors.

## Retention and rollback

`bin/purge.php` is CLI-only. This repository does not schedule the daily purge: configure an owner-scoped cPanel Cron Job to run it every day after the coordinated backup, record its JSON output and exit status, and alert an operator if it fails. The manual GitHub `Rumahweb Presensi Exact Cleanup` workflow removes explicitly selected events; it is not the retention scheduler. Purge retains attendance events and removes photos for completed pairs older than `retention_days`. Open sessions and photos needed for eligible WhatsApp retries remain available. An expired photo is marked on the corresponding event, and a later run reconciles interrupted photo deletions. Historical events already removed by an earlier purge can only be recovered from a verified backup.

Daily retention:

```bash
php /home/<hosting-user>/public_html/absen/bin/purge.php
```

The configured photo retention does not erase photos already delivered to WhatsApp or copies in encrypted backups. `docs/BACKUP_RESTORE.md` sets targets of 35 daily and 12 month-end archives, but this repository does not prove the hosting scheduler, archive inventory, or deletion job is active. Verify those separately and include backup and WhatsApp copies in the approved evidence-retention policy.

Rollback application directories only. Never delete private attendance evidence, private config, or sessions during application rollback. If submission must be disabled, remove/rename only public `/absen`; retain `/admin` and private evidence for readback.
