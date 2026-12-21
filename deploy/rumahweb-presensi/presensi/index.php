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
  <link rel="icon" href="/presensi/brand/hollawall-logo.png" />
  <title>Presensi Hollawall</title>
  <link rel="stylesheet" href="/presensi/assets/presensi.css?v=20261221-session-restore" />
  <script src="/presensi/assets/presensi.js?v=20261221-session-restore" defer></script>
</head>
<body>
  <header class="site-head">
    <div class="site-head-inner">
      <a class="brand-lockup" href="/presensi/" aria-label="Presensi Hollawall">
      <img src="/presensi/brand/hollawall-logo.png" alt="" />
        <span class="brand-copy"><strong>Presensi lapangan</strong><small>Hollawall Group</small></span>
      </a>
      <span class="site-head-note">Bukti aktivitas kerja</span>
    </div>
  </header>
  <main class="compact-main">
    <section id="session-loader" class="session-loader" role="status" aria-live="polite" aria-busy="true">
      <span class="session-spinner" aria-hidden="true"></span>
      <div><p class="eyebrow">Hollawall</p><h1 id="session-loader-title">Memulihkan sesi…</h1><p id="session-loader-copy">Sebentar, menyiapkan presensi Anda.</p><button id="session-retry" type="button" class="text-button" hidden>Coba lagi</button></div>
    </section>

    <section id="login-card" class="login-card" aria-labelledby="login-title" hidden>
      <p class="eyebrow">Hollawall</p>
      <h1 id="login-title">Masuk</h1>
      <p class="login-copy">Masuk dengan nama yang terdaftar di dashboard.</p>
      <div id="login-notice" class="notice" role="alert" aria-live="polite" hidden></div>
      <form id="login-form" novalidate>
        <label><span>Nama pegawai</span><input id="employee-name" name="name" autocomplete="off" autocapitalize="words" maxlength="100" required /></label>
        <button id="login-button" type="submit" class="submit-button"><span>Masuk</span></button>
      </form>
    </section>

    <section id="presensi-card" class="presensi-card" aria-labelledby="form-title" hidden>
      <div class="card-head">
        <div class="session-heading"><p id="employee-greeting" class="eyebrow"></p><h1 id="form-title"><span class="next-label">Selanjutnya</span><span id="action-badge" class="action-badge">CHECK-IN</span></h1></div>
        <button id="logout-button" type="button" class="text-button">Keluar</button>
        <svg class="hero-contours" viewBox="0 0 720 260" aria-hidden="true" focusable="false">
          <path d="M-40 230C110 80 190 88 310 142s204 40 356-92" />
          <path d="M30 284C180 134 264 140 382 190s212 30 370-96" />
          <path d="M184 288C312 176 412 186 512 218s170 12 246-52" />
        </svg>
        <svg class="hero-swipe" viewBox="0 0 260 48" aria-hidden="true" focusable="false"><path d="M5 27c28-27 37-20 54-3 19 20 35-15 58-5 19 8 26 18 46 14 27-6 42-13 91-8" /></svg>
      </div>
      <div id="notice" class="notice" role="status" aria-live="polite" hidden></div>
      <form id="presensi-form" novalidate>
        <section class="project-field" aria-labelledby="destination-title">
          <div class="field-heading">
            <div><span id="destination-title">Lokasi kerja</span><small>Pilih Kantor atau unit usaha, lalu pilih Project aktif.</small></div>
            <span id="destination-count" class="field-count" aria-live="polite"></span>
          </div>
          <select id="project" class="destination-native-select" name="destination_id" required disabled aria-hidden="true" tabindex="-1"><option value="">Pilih Kantor atau Project aktif</option></select>
          <div id="destination-picker" class="destination-picker" hidden>
            <button id="office-choice" type="button" class="office-choice" data-destination-id="office" data-destination-type="office">
              <span class="office-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 20V7.5L12 4l8 3.5V20M8 20v-5h8v5M8 10h.01M12 10h.01M16 10h.01"/></svg></span>
              <span><strong>Kantor</strong><small>Operasional kantor</small></span>
              <span class="choice-arrow" aria-hidden="true">→</span>
            </button>
            <div id="company-groups" class="company-groups" aria-label="Pilih unit usaha"></div>
            <div id="project-browser" class="project-browser" hidden>
              <div class="browser-heading">
                <button id="back-to-companies" type="button" class="back-button">← <span>Pilih unit lain</span></button>
                <span id="browser-unit-label" class="browser-unit-label"></span>
              </div>
              <label class="project-search"><span class="sr-only">Cari Project</span><input id="project-search" type="search" autocomplete="off" placeholder="Cari nama Project…" /></label>
              <div class="project-results-heading"><strong id="project-results-label">Project aktif</strong><span id="project-results-count"></span></div>
              <div id="project-results" class="project-results" role="listbox" aria-label="Project aktif"></div>
            </div>
            <div id="selected-destination" class="selected-destination" hidden>
              <span class="selected-kicker">Tujuan dipilih</span>
              <strong id="selected-name"></strong>
              <button id="change-destination" type="button" class="change-destination">Ganti tujuan</button>
            </div>
          </div>
          <small id="project-context" class="project-context" hidden></small>
        </section>
        <section class="proof-panel" aria-labelledby="camera-title">
          <div class="proof-section-head">
            <div><span class="section-kicker">Bukti aktivitas</span><h2 id="camera-title">Selfie dan lokasi</h2></div>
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
