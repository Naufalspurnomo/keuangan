(() => {
  'use strict'
  const PRESENSI_CLIENT_MAX_SELFIE_BYTES = 250_000
  const $ = (id) => document.getElementById(id)
  const loginCard = $('login-card')
  const loginForm = $('login-form')
  const loginNotice = $('login-notice')
  const loginButton = $('login-button')
  const presensiCard = $('presensi-card')
  const form = $('presensi-form')
  const project = $('project')
  const projectContext = $('project-context')
  const selectedName = $('selected-name')
  const action = $('action')
  const badge = $('action-badge')
  const notice = $('notice')
  const video = $('camera')
  const preview = $('selfie-preview')
  const placeholder = $('camera-placeholder')
  const openCameraButton = $('open-camera')
  const cameraRequirements = $('camera-requirements')
  const captureButton = $('capture-selfie')
  const retakeButton = $('retake-selfie')
  const cameraState = $('camera-state')
  const locationState = $('location-state')
  const locationCopy = $('location-copy')
  const locationDetail = $('location-detail')
  const submitButton = $('submit-presensi')

  let csrf = ''
  let captureToken = ''
  let stream = null
  let selfieBlob = null
  let selfieObservedAtMs = 0
  let position = null
  let locationObservedAtMs = 0
  let busy = false
  let cameraBusy = false
  let statusBusy = false
  let statusKnown = false
  let proofBusy = false
  let refreshQueued = false
  let activeDestination = null
  let requestedProjectId = new URLSearchParams(window.location.search).get('project_id') || ''
  let submissionId = null
  let hasDestinations = false
  let authenticated = false

  function newSubmissionId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    return `sub-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
  }
  function show(element, message, tone = 'error', retry = null) {
    element.hidden = false
    element.className = `notice ${tone}`
    element.textContent = message
    if (tone === 'success' || tone === 'error') element.scrollIntoView?.({ block: 'nearest' })
    if (retry) {
      const button = document.createElement('button')
      button.type = 'button'; button.className = 'notice-action'; button.textContent = 'Coba lagi'
      button.addEventListener('click', retry, { once: true }); element.append(button)
    }
  }
  function clear(element) { element.hidden = true; element.textContent = '' }
  function stopCamera() { if (stream) stream.getTracks().forEach((track) => track.stop()); stream = null; video.srcObject = null }
  function showLogin(message = '') {
    authenticated = false; statusKnown = false; activeDestination = null; stopCamera(); presensiCard.hidden = true; loginCard.hidden = false
    if (message) show(loginNotice, message); else clear(loginNotice)
    $('employee-pin').value = ''
  }
  function updateCameraAvailability() {
    const ready = Boolean(authenticated && statusKnown && project.value && !cameraBusy && !statusBusy && !busy)
    openCameraButton.disabled = !ready
    openCameraButton.textContent = cameraBusy ? 'Menyiapkan kamera…' : 'Buka kamera'
    selectedName.textContent = activeDestination?.name || (project.value ? project.selectedOptions[0]?.textContent : '') || ''
    selectedName.hidden = !selectedName.textContent || (!project.disabled && selectedName.textContent.length < 27)
    retakeButton.disabled = busy || statusBusy
    submitButton.setAttribute('aria-busy', String(busy))
    cameraRequirements.textContent = !statusKnown ? 'Memastikan status presensi.' : !project.value ? 'Pilih tujuan kerja terlebih dahulu.' : ready ? 'Kamera siap.' : 'Tunggu proses selesai.'
  }
  const actionLabel = () => action.value === 'check_out' ? 'Check-out' : 'Check-in'
  function updateSubmit() {
    if (!statusKnown) {
      submitButton.disabled = true
      submitButton.querySelector('span').textContent = 'Status belum terverifikasi'
      submitButton.querySelector('small').textContent = 'Pastikan status presensi tersedia'
      return
    }
    const ready = Boolean(authenticated && statusKnown && !statusBusy && project.value && selfieBlob && position && !busy)
    submitButton.disabled = !ready
    submitButton.querySelector('span').textContent = busy ? 'Mengirim bukti…' : `Kirim ${actionLabel()}`
    submitButton.querySelector('small').textContent = busy ? 'Tunggu konfirmasi' : ready ? 'Selfie dan lokasi siap' : 'Selfie dan lokasi wajib'
  }
  function resetProof() {
    stopCamera()
    if (preview.src) URL.revokeObjectURL(preview.src)
    selfieBlob = null; selfieObservedAtMs = 0; position = null; locationObservedAtMs = 0
    video.hidden = true; preview.hidden = true; preview.removeAttribute('src'); placeholder.hidden = false
    captureButton.hidden = true; captureButton.disabled = true; retakeButton.hidden = true; openCameraButton.hidden = false
    cameraState.textContent = 'Belum siap'; cameraState.className = 'state-pill'
    locationState.textContent = 'Belum siap'; locationState.className = 'state-pill'
    locationCopy.textContent = 'Aktifkan GPS untuk melanjutkan'
    locationDetail.textContent = 'Koordinat dan akurasi tersimpan bersama selfie.'
    updateCameraAvailability(); updateSubmit()
  }
  function setAction(nextAction) {
    action.value = nextAction
    badge.textContent = nextAction === 'check_out' ? 'CHECK-OUT' : 'CHECK-IN'
    badge.className = `action-badge ${nextAction === 'check_out' ? 'checkout' : ''}`
    updateSubmit()
  }
  async function requestJson(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options })
    let payload = null
    try { payload = await response.json() } catch { payload = null }
    if (!response.ok) {
      const error = new Error(payload?.error?.message || 'Permintaan belum dapat diproses.')
      error.status = response.status; error.authoritative = response.status < 500
      throw error
    }
    return payload
  }
  function populateDestinations(rows) {
    project.replaceChildren(new Option('Pilih Kantor atau Project aktif', ''))
    for (const row of rows) {
      const option = new Option(row.type === 'office' ? row.name : `${row.name} · ${row.company}`, row.id)
      option.dataset.destinationType = row.type
      project.append(option)
    }
    hasDestinations = rows.length > 0
    if (!hasDestinations) project.options[0].textContent = 'Tujuan presensi belum tersedia'
  }
  async function loadBootstrap() {
    const payload = await requestJson('/absen/api/bootstrap.php')
    csrf = payload.csrf
    if (!payload.authenticated) { showLogin(); return }
    authenticated = true; statusKnown = false; captureToken = payload.capture_token
    $('employee-greeting').textContent = `Halo, ${payload.employee.name}`
    const destinations = Array.isArray(payload.destinations)
      ? payload.destinations
      : (payload.projects || []).map((row) => ({ ...row, type: 'project' }))
    populateDestinations(destinations)
    loginCard.hidden = true; presensiCard.hidden = false; project.disabled = !hasDestinations
    await loadStatus()
  }
  async function login(event) {
    event.preventDefault()
    if (busy) return
    clear(loginNotice); busy = true; loginButton.disabled = true
    const body = new URLSearchParams({ csrf, code: $('employee-code').value.trim(), pin: $('employee-pin').value })
    try {
      await requestJson('/absen/api/login.php', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body })
      await loadBootstrap()
    } catch (error) { show(loginNotice, error instanceof Error ? error.message : 'Kode pegawai atau PIN tidak valid.') }
    finally { busy = false; loginButton.disabled = false; updateCameraAvailability(); updateSubmit(); flushQueuedStatusRefresh() }
  }
  async function logout() {
    if (busy) return
    busy = true
    const body = new URLSearchParams({ csrf })
    try { await requestJson('/absen/api/logout.php', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body }) }
    catch { /* Local screen still closes; server expiry remains bounded. */ }
    finally { busy = false; csrf = ''; captureToken = ''; await loadBootstrap().catch(() => showLogin('Sesi berakhir. Muat ulang halaman.')) }
  }
  async function fetchStatus(exactSubmissionId = null, exactAction = '', destinationType = '', destinationId = '') {
    const query = exactSubmissionId ? `?submission_id=${encodeURIComponent(exactSubmissionId)}&submission_action=${encodeURIComponent(exactAction)}&submission_destination_type=${encodeURIComponent(destinationType)}&submission_destination_id=${encodeURIComponent(destinationId)}` : ''
    return requestJson(`/absen/api/status.php${query}`)
  }
  async function loadStatus(preserveNotice = false, background = false) {
    if (!authenticated) return
    if (statusBusy) { refreshQueued = true; return }
    const hadKnownStatus = statusKnown
    const previousAction = action.value
    const previousActiveDestinationId = activeDestination ? `${activeDestination.type}:${activeDestination.id}` : null
    const previousSelection = project.value
    if (!preserveNotice) submissionId = null
    statusBusy = true; project.disabled = true; updateCameraAvailability(); updateSubmit()
    if (!hadKnownStatus) { action.value = ''; badge.textContent = 'MEMERIKSA STATUS'; badge.className = 'action-badge pending' }
    if (!preserveNotice && !background) clear(notice)
    try {
      const payload = await fetchStatus()
      const nextActiveDestination = payload.active_destination || (payload.active_project ? { ...payload.active_project, type: 'project' } : null)
      if (!['check_in', 'check_out'].includes(payload.next_action)
        || (payload.next_action === 'check_out' && (!nextActiveDestination?.id || !nextActiveDestination?.name || !['office', 'project'].includes(nextActiveDestination?.type)))
        || (payload.next_action === 'check_in' && nextActiveDestination)) {
        throw new Error('Status sesi tidak konsisten. Coba perbarui status presensi.')
      }
      const stateChanged = !hadKnownStatus
        || previousAction !== payload.next_action
        || previousActiveDestinationId !== (nextActiveDestination ? `${nextActiveDestination.type}:${nextActiveDestination.id}` : null)
      if (stateChanged) resetProof()
      activeDestination = nextActiveDestination
      setAction(payload.next_action)
      for (const option of [...project.options]) { if (option.dataset.historical === 'true') option.remove(); else option.disabled = false }
      projectContext.hidden = true; projectContext.textContent = ''
      if (nextActiveDestination) {
        if (![...project.options].some((option) => option.value === activeDestination.id && option.dataset.destinationType === activeDestination.type)) {
          const label = activeDestination.type === 'office' ? activeDestination.name : `${activeDestination.name} · Project ditutup`
          const historical = new Option(label, activeDestination.id)
          historical.dataset.historical = 'true'; historical.dataset.destinationType = activeDestination.type; project.append(historical)
        }
        project.value = activeDestination.id
        if (requestedProjectId && (activeDestination.type !== 'project' || requestedProjectId !== activeDestination.id)) {
          projectContext.textContent = `Check-out di ${activeDestination.name} dulu. Project QR dipilih setelahnya.`
          projectContext.hidden = false
        } else if (!preserveNotice || background && stateChanged) show(notice, 'Selesaikan sesi ini sebelum pindah tujuan.', 'info')
      } else if (requestedProjectId) {
        const requestedOption = [...project.options].find((option) => option.value === requestedProjectId && option.dataset.destinationType === 'project')
        if (requestedOption) {
          project.value = requestedProjectId
          projectContext.textContent = 'Dipilih dari QR. Pastikan sesuai lokasi kerja.'
          projectContext.hidden = false
        } else {
          show(notice, 'Project dari QR tidak aktif. Pilih tujuan lain.')
        }
      } else {
        if (stateChanged || previousActiveDestinationId) project.value = ''
        else if ([...project.options].some((option) => option.value === previousSelection && option.dataset.historical !== 'true')) project.value = previousSelection
        if (!hasDestinations && (!preserveNotice || background)) show(notice, 'Tujuan presensi belum tersedia. Hubungi admin.', 'info')
      }
      if (background && stateChanged && !activeDestination && notice.classList.contains('info') && notice.textContent.startsWith('Sesi aktif: ')) clear(notice)
      statusKnown = true
    } catch (error) {
      if (error?.status === 401) { showLogin('Sesi berakhir. Silakan masuk lagi.'); return }
      statusKnown = false
      action.value = ''; badge.textContent = 'STATUS BELUM PASTI'; badge.className = 'action-badge pending'
      show(notice, error instanceof Error ? error.message : 'Status presensi belum tersedia.', 'error', () => loadStatus())
    } finally {
      statusBusy = false
      project.disabled = !authenticated || !statusKnown || Boolean(activeDestination) || !hasDestinations
      updateCameraAvailability(); updateSubmit()
      flushQueuedStatusRefresh()
    }
  }

  function flushQueuedStatusRefresh() {
    if (!refreshQueued || !authenticated || busy || cameraBusy || proofBusy || statusBusy) return
    refreshQueued = false
    window.setTimeout(() => { void loadStatus(true, true) }, 0)
  }

  function refreshStatusWhenAvailable() {
    if (!authenticated || document.hidden) return
    if (statusBusy || busy || cameraBusy || proofBusy) { refreshQueued = true; return }
    void loadStatus(true, true)
  }
  async function openCamera() {
    if (cameraBusy || !authenticated || !statusKnown || statusBusy || !project.value) return
    submissionId = null; clear(notice); cameraBusy = true; resetProof(); updateCameraAvailability()
    if (!navigator.mediaDevices?.getUserMedia) { cameraBusy = false; updateCameraAvailability(); show(notice, 'Browser ini tidak mendukung kamera langsung.'); return }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'user' }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false })
      video.srcObject = stream; video.hidden = false; placeholder.hidden = true; openCameraButton.hidden = true
      cameraState.textContent = 'Menyiapkan kamera'; cameraState.className = 'state-pill working'; await video.play()
      await new Promise((resolve, reject) => {
        const deadline = window.setTimeout(() => reject(new Error('Kamera belum menghasilkan gambar.')), 5000)
        const ready = () => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth >= 320 && video.videoHeight >= 240
          ? (window.clearTimeout(deadline), requestAnimationFrame(() => requestAnimationFrame(resolve))) : requestAnimationFrame(ready)
        ready()
      })
      captureButton.hidden = false; captureButton.disabled = false; cameraState.textContent = 'Kamera aktif'; cameraState.className = 'state-pill ready'
    } catch { show(notice, 'Kamera belum dapat digunakan. Izinkan Kamera lalu coba lagi.'); resetProof() }
    finally {
      cameraBusy = false; updateCameraAvailability()
      flushQueuedStatusRefresh()
    }
  }
  function getLocation() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('Perangkat tidak mendukung lokasi.'))
      navigator.geolocation.getCurrentPosition(resolve, () => reject(new Error('Lokasi belum dapat dibaca. Izinkan Lokasi, aktifkan GPS, lalu coba lagi.')), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
    })
  }
  async function frameBlob() {
    const sourceWidth = video.videoWidth
    const sourceHeight = video.videoHeight
    if (sourceWidth < 320 || sourceHeight < 240) throw new Error('Gambar kamera belum siap. Ambil ulang selfie.')
    // Freeze the frame once, so retries cannot capture a later pose.
    let frame = null
    const profiles = [
      { maxDimension: 1280, quality: 0.86 },
      { maxDimension: 1024, quality: 0.78 },
      { maxDimension: 960, quality: 0.72 },
      { maxDimension: 800, quality: 0.68 },
      { maxDimension: 640, quality: 0.62 },
    ]
    for (const profile of profiles) {
      const scale = Math.min(1, profile.maxDimension / Math.max(sourceWidth, sourceHeight))
      const width = Math.max(1, Math.round(sourceWidth * scale))
      const height = Math.max(1, Math.round(sourceHeight * scale))
      if (width < 320 || height < 240) continue
      const canvas = document.createElement('canvas')
      canvas.width = width; canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Selfie tidak dapat diproses.')
      if (!frame) {
        context.translate(width, 0)
        context.scale(-1, 1)
        context.drawImage(video, 0, 0, width, height)
        frame = canvas
      } else {
        context.drawImage(frame, 0, 0, width, height)
      }
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((result) => result ? resolve(result) : reject(new Error('Selfie tidak dapat diproses.')), 'image/jpeg', profile.quality)
      })
      if (blob.type !== 'image/jpeg' || blob.size < 1_024) throw new Error('Browser tidak menghasilkan foto JPEG yang valid. Ambil ulang selfie.')
      if (blob.size <= PRESENSI_CLIENT_MAX_SELFIE_BYTES) return blob
    }
    throw new Error('Selfie belum bisa diperkecil ke 250 KB. Ambil ulang dengan cahaya cukup dan latar sederhana.')
  }
  async function captureProof() {
    if (!stream || proofBusy || !statusKnown || statusBusy) return
    proofBusy = true
    clear(notice); captureButton.disabled = true; captureButton.textContent = 'Membaca selfie & GPS…'; locationState.textContent = 'Mencari GPS'; locationState.className = 'state-pill working'
    try {
      const [blob, observed] = await Promise.all([frameBlob(), getLocation()])
      selfieBlob = blob; selfieObservedAtMs = Date.now(); position = observed.coords; locationObservedAtMs = Number(observed.timestamp) || Date.now(); stopCamera()
      preview.src = URL.createObjectURL(blob); preview.hidden = false; captureButton.hidden = true; video.hidden = true; placeholder.hidden = true; retakeButton.hidden = false; openCameraButton.hidden = true
      cameraState.textContent = 'Selfie siap'; cameraState.className = 'state-pill ready'; locationState.textContent = 'GPS siap'; locationState.className = 'state-pill ready'
      locationCopy.textContent = `${position.latitude.toFixed(6)}, ${position.longitude.toFixed(6)}`; locationDetail.textContent = `Akurasi ±${Math.round(position.accuracy)} m.`
    } catch (error) { show(notice, error instanceof Error ? error.message : 'Bukti belum lengkap.'); selfieBlob = null; position = null; locationState.textContent = 'Bukti belum lengkap'; locationState.className = 'state-pill error'; captureButton.disabled = false }
    finally {
      proofBusy = false; captureButton.textContent = 'Ambil selfie & lokasi'; updateSubmit()
      flushQueuedStatusRefresh()
    }
  }
  async function submitPresensi(event) {
    event.preventDefault()
    if (!authenticated || !statusKnown || !selfieBlob || !position || !project.value || busy || statusBusy) return
    const selectedOption = project.selectedOptions[0]
    const submitted = {
      destinationType: activeDestination?.type || selectedOption?.dataset.destinationType || 'project',
      destinationId: activeDestination?.id || project.value,
      action: action.value,
      submissionId: submissionId || newSubmissionId(),
    }
    submissionId = submitted.submissionId; clear(notice); busy = true; project.disabled = true; updateCameraAvailability(); updateSubmit()
    const body = new FormData()
    body.set('csrf', csrf); body.set('capture_token', captureToken); body.set('submission_id', submitted.submissionId); body.set('destination_type', submitted.destinationType); body.set('destination_id', submitted.destinationId); body.set('action', submitted.action)
    body.set('latitude', String(position.latitude)); body.set('longitude', String(position.longitude)); body.set('accuracy_m', String(position.accuracy)); body.set('location_observed_at_ms', String(locationObservedAtMs)); body.set('selfie_observed_at_ms', String(selfieObservedAtMs)); body.set('selfie', selfieBlob, 'selfie.jpg')
    try {
      const payload = await requestJson('/absen/api/submit.php', { method: 'POST', body })
      csrf = payload.csrf; captureToken = payload.capture_token; submissionId = null
      show(notice, `Berhasil ${payload.record.action === 'check_in' ? 'Check-in' : 'Check-out'} di ${payload.record.destination_name || payload.record.project_name}.`, 'success'); await loadStatus(true)
    } catch (error) {
      if (error?.status === 401) { showLogin('Sesi berakhir. Silakan masuk lagi.'); return }
      try {
        const state = await fetchStatus(submitted.submissionId, submitted.action, submitted.destinationType, submitted.destinationId)
        if (state.submission_received && state.recovery?.csrf && state.recovery?.capture_token) {
          csrf = state.recovery.csrf; captureToken = state.recovery.capture_token; submissionId = null; await loadStatus(true); show(notice, 'Presensi berhasil. Status diperbarui.', 'success')
        } else { if (error?.authoritative) submissionId = null; await loadStatus(true); show(notice, error.message, 'error') }
      } catch { show(notice, error instanceof Error ? error.message : 'Presensi belum dapat dikirim.', 'error', () => submitButton.click()) }
    } finally {
      busy = false; project.disabled = !statusKnown || Boolean(activeDestination) || !hasDestinations; updateCameraAvailability(); updateSubmit()
      flushQueuedStatusRefresh()
    }
  }

  loginForm.addEventListener('submit', login)
  $('logout-button').addEventListener('click', logout)
  project.addEventListener('change', () => { submissionId = null; requestedProjectId = ''; projectContext.hidden = true; resetProof(); clear(notice) })
  openCameraButton.addEventListener('click', openCamera); captureButton.addEventListener('click', captureProof); retakeButton.addEventListener('click', openCamera)
  form.addEventListener('submit', submitPresensi); window.addEventListener('pagehide', stopCamera)
  window.addEventListener('focus', refreshStatusWhenAvailable)
  window.addEventListener('pageshow', (event) => { if (event.persisted) refreshStatusWhenAvailable() })
  document.addEventListener('visibilitychange', refreshStatusWhenAvailable)
  loadBootstrap().catch(() => showLogin('Formulir presensi belum tersedia.'))
})()
