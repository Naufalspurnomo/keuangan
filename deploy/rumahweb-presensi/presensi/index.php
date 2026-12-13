<?php
declare(strict_types=1);
header("Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
header('Permissions-Policy: camera=(self), geolocation=(self), microphone=()');
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('X-Robots-Tag: noindex, nofollow, noarchive');
header('Cache-Control: no-store');
?>
<!doctype html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#163746" />
  <link rel="icon" href="/absen/brand/hollawall-logo.png" />
  <title>Presensi Hollawall</title>
  <link rel="stylesheet" href="/absen/assets/presensi.css" />
  <script src="/absen/assets/presensi.js" defer></script>
</head>
<body>
  <header class="site-head">
    <a class="brand-lockup" href="/absen/" aria-label="Hollawall">
      <img src="/absen/brand/hollawall-logo.png" alt="" />
      <span>Presensi Hollawall</span>
    </a>
  </header>
  <main class="compact-main">
    <section id="login-card" class="login-card" aria-labelledby="login-title">
      <p class="eyebrow">Hollawall</p>
      <h1 id="login-title">Masuk</h1>
      <p class="login-copy">Gunakan kode pegawai dan PIN untuk mulai.</p>
      <div id="login-notice" class="notice" role="alert" aria-live="polite" hidden></div>
      <form id="login-form" novalidate>
        <label><span>Kode pegawai</span><input id="employee-code" name="code" autocomplete="username" autocapitalize="characters" maxlength="32" required /></label>
        <label><span>PIN</span><input id="employee-pin" name="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="128" required /></label>
        <button id="login-button" type="submit" class="submit-button"><span>Masuk</span></button>
      </form>
    </section>

    <section id="presensi-card" class="presensi-card" aria-labelledby="form-title" hidden>
      <div class="card-head">
        <div><p id="employee-greeting" class="eyebrow"></p><h1 id="form-title"><span class="next-label">Selanjutnya</span><span id="action-badge" class="action-badge">CHECK-IN</span></h1></div>
        <button id="logout-button" type="button" class="text-button">Keluar</button>
      </div>
      <div id="notice" class="notice" role="status" aria-live="polite" hidden></div>
      <form id="presensi-form" novalidate>
        <label class="project-field"><span>Tujuan kerja</span><select id="project" name="destination_id" required disabled><option value="">Pilih Kantor atau Project aktif</option></select><span id="selected-name" hidden></span><small id="project-context" class="project-context" hidden></small></label>
        <section class="proof-panel" aria-labelledby="camera-title">
          <div class="proof-section-head">
            <div><h2 id="camera-title">Selfie dan lokasi</h2></div>
            <span id="camera-state" aria-live="polite" class="state-pill">Belum siap</span>
          </div>
          <div class="evidence-layout">
            <div class="camera-column">
              <div class="camera-frame">
                <video id="camera" autoplay muted playsinline hidden></video>
                <img id="selfie-preview" alt="Pratinjau selfie presensi" hidden />
                <div id="camera-placeholder" class="camera-placeholder">
                  <svg aria-hidden="true" viewBox="0 0 32 32"><path d="M4 9.5h5l2-3h10l2 3h5v16H4z"/><circle cx="16" cy="17" r="5"/></svg>
                  <strong>Wajah harus terlihat utuh. GPS dibaca saat mengambil foto.</strong>
                </div>
              </div>
              <div class="camera-actions">
                <button id="open-camera" type="button" class="primary-button" disabled>Buka kamera</button>
                <button id="capture-selfie" type="button" class="primary-button" disabled>Ambil selfie & lokasi</button>
                <button id="retake-selfie" type="button" class="text-button" hidden>Ambil ulang</button>
              </div>
              <p id="camera-requirements" class="proof-requirements">Pilih tujuan kerja terlebih dahulu.</p>
            </div>
            <section class="location-section" aria-labelledby="location-title">
              <div class="location-head"><h3 id="location-title">Lokasi</h3><span id="location-state" aria-live="polite" class="state-pill">Belum siap</span></div>
              <div class="location-card"><span class="location-dot" aria-hidden="true"></span><div><strong id="location-copy">Menunggu GPS</strong><small id="location-detail">Dibaca saat selfie diambil.</small></div></div>
            </section>
          </div>
        </section>
        <input type="hidden" id="action" name="action" value="check_in" />
        <button id="submit-presensi" type="submit" class="submit-button" disabled><span>Kirim Check-in</span><small>Selfie dan lokasi wajib</small></button>
      </form>
    </section>
  </main>
</body>
</html>
