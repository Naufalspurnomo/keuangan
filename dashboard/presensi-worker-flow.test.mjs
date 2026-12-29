import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/dom'

const page = readFileSync(resolve(process.cwd(), '../deploy/rumahweb-presensi/presensi/index.php'), 'utf8')
const script = readFileSync(resolve(process.cwd(), '../deploy/rumahweb-presensi/assets/presensi.js'), 'utf8')
const body = page.match(/<body>([\s\S]*?)<\/body>/i)?.[1]
if (!body) throw new Error('Presensi page body not found')

const office = { type: 'office', id: 'office', name: 'Kantor', company: 'Hollawall' }
const projectA = { type: 'project', id: 'project-a', name: 'Mural Holla Bandung', company: 'Holla' }
const projectB = { type: 'project', id: 'project-b', name: 'Mural Sentosa Surabaya', company: 'Holla' }
const session = {
  version: 'presensi.session.v1',
  authenticated: true,
  employee: { id: 'anton', name: 'Anton' },
  csrf: 'csrf-test',
  capture_token: 'capture-test',
}
const destinations = {
  version: 'presensi.destinations.v1',
  projects: [projectA, projectB],
  destinations: [office, projectA, projectB],
}

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload }
}

function lifecycleResponse(url) {
  if (String(url).endsWith('/session.php')) return response(session)
  if (String(url).endsWith('/destinations.php')) return response(destinations)
  return null
}

function activeStatus(project = projectA) {
  return {
    version: 'presensi.status.v1', next_action: 'check_out',
    active_project: project.type === 'project' ? project : null,
    active_destination: project,
  }
}

describe('worker attendance page state sync', () => {
  const refreshTriggers = [
    ['focus', (pageWindow) => pageWindow.dispatchEvent(new pageWindow.Event('focus'))],
    ['tab visibility', (pageWindow) => pageWindow.document.dispatchEvent(new pageWindow.Event('visibilitychange'))],
    ['bfcache restore', (pageWindow) => {
      const event = new pageWindow.Event('pageshow')
      Object.defineProperty(event, 'persisted', { value: true })
      pageWindow.dispatchEvent(event)
    }],
  ]
  let dom
  afterEach(() => {
    dom?.window.close()
    dom = undefined
  })

  function startPage(fetchMock, search = '') {
    dom = new JSDOM(`<!doctype html><html lang="id"><body>${body}</body></html>`, {
      url: `http://localhost/presensi/${search}`,
      runScripts: 'outside-only',
    })
    Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: false })
    dom.window.fetch = fetchMock
    dom.window.eval(script)
    return dom.window
  }

  it('keeps project actions locked when the server cannot confirm the current state', async () => {
    let statusCalls = 0
    const fetchMock = vi.fn(async (url) => {
      const lifecycle = lifecycleResponse(url)
      if (lifecycle) return lifecycle
      statusCalls += 1
      return statusCalls === 1
        ? response({ error: { message: 'Status presensi sementara tidak tersedia.' } }, 503)
        : response(activeStatus())
    })
    const pageWindow = startPage(fetchMock)
    const project = pageWindow.document.getElementById('project')
    const notice = pageWindow.document.getElementById('notice')
    await waitFor(() => expect(notice.textContent).toContain('Status presensi'), { container: pageWindow.document.body })
    expect(project.disabled).toBe(true)
    expect(pageWindow.document.getElementById('action-badge').textContent).toBe('STATUS BELUM PASTI')
    expect(pageWindow.document.getElementById('open-camera').disabled).toBe(true)
    expect(pageWindow.document.getElementById('submit-presensi').disabled).toBe(true)

    pageWindow.document.querySelector('.notice-action').click()
    await waitFor(() => expect(pageWindow.document.getElementById('action-badge').textContent).toBe('CHECK-OUT'), { container: pageWindow.document.body })
    expect(project.value).toBe(projectA.id)
    expect(project.disabled).toBe(true)
  })

  it('opens directly in check-out mode when the employee already has an active project', async () => {
    const fetchMock = vi.fn(async (url) => lifecycleResponse(url) || response(activeStatus()))
    const pageWindow = startPage(fetchMock)

    await waitFor(() => expect(pageWindow.document.getElementById('action-badge').textContent).toBe('CHECK-OUT'), { container: pageWindow.document.body })

    expect(pageWindow.document.getElementById('employee-greeting').textContent).toBe('Halo, Anton')
    expect(pageWindow.document.getElementById('project').value).toBe(projectA.id)
    expect(pageWindow.document.getElementById('project').disabled).toBe(true)
    expect(pageWindow.document.getElementById('action-badge').textContent).toBe('CHECK-OUT')
    expect(pageWindow.document.getElementById('submit-presensi').querySelector('span').textContent).toBe('Kirim Check-out')
  })

  it('preselects Kantor when the office QR was scanned', async () => {
    const window = startPage(vi.fn(async (url) => lifecycleResponse(url)
      || response({ version: 'presensi.status.v1', next_action: 'check_in', active_project: null, active_destination: null })), '?destination=office')
    await waitFor(() => expect(window.document.getElementById('project').value).toBe('office'))
    expect(window.document.body.textContent).toContain('Dipilih dari QR.')
  })

  it('does not ask to switch when the office QR is scanned to check out of the office', async () => {
    const window = startPage(vi.fn(async (url) => lifecycleResponse(url) || response(activeStatus(office))), '?destination=office')
    await waitFor(() => expect(window.document.getElementById('action').value).toBe('check_out'))
    expect(window.document.body.textContent).not.toContain('dipilih setelahnya')
  })

  it('offers Kantor as an attendance destination without treating it as a finance project', async () => {
    const fetchMock = vi.fn(async (url) => lifecycleResponse(url)
      || response({ version: 'presensi.status.v1', next_action: 'check_in', active_project: null, active_destination: null }))
    const pageWindow = startPage(fetchMock)
    const destination = pageWindow.document.getElementById('project')

    await waitFor(() => expect(destination.options).toHaveLength(4), { container: pageWindow.document.body })
    expect(destination.options[1].value).toBe('office')
    expect(destination.options[1].dataset.destinationType).toBe('office')
    expect(destination.options[1].textContent).toBe('Kantor')
    expect(destination.options[2].value).toBe(projectA.id)
    expect(destination.options[2].dataset.destinationType).toBe('project')
  })

  it.each([false, true])('enforces the selfie size limit (all profiles oversized: %s)', async (alwaysOversized) => {
    const fetchMock = vi.fn(async (url) => {
      const lifecycle = lifecycleResponse(url)
      if (lifecycle) return lifecycle
      if (String(url).endsWith('/submit.php')) {
        return response({ version: 'presensi.submission.v1', csrf: 'csrf-next', capture_token: 'capture-next', record: { action: 'check_in', project_name: projectA.name } })
      }
      return response({ version: 'presensi.status.v1', next_action: 'check_in', active_project: null })
    })
    const pageWindow = startPage(fetchMock)
    const document = pageWindow.document
    const project = document.getElementById('project')
    await waitFor(() => {
      expect(project.options).toHaveLength(4)
      expect(project.disabled).toBe(false)
    }, { container: document.body })
    project.value = office.id
    project.dispatchEvent(new pageWindow.Event('change', { bubbles: true }))
    await waitFor(() => expect(document.getElementById('open-camera').disabled).toBe(false), { container: document.body })

    const video = document.getElementById('camera')
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 3840 })
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 2160 })
    Object.defineProperty(video, 'readyState', { configurable: true, value: 2 })
    video.play = vi.fn().mockResolvedValue(undefined)
    pageWindow.requestAnimationFrame = (callback) => { callback(); return 1 }
    const stream = { getTracks: () => [{ stop: vi.fn() }] }
    Object.defineProperty(pageWindow.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue(stream) } })
    Object.defineProperty(pageWindow.navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: (success) => success({ coords: { latitude: -6.2, longitude: 106.8, accuracy: 12 }, timestamp: Date.now() }) },
    })
    pageWindow.URL.createObjectURL = vi.fn(() => 'blob:captured-selfie')

    const encodings = []
    const createElement = document.createElement.bind(document)
    document.createElement = (name, options) => {
      const element = createElement(name, options)
      if (String(name).toLowerCase() === 'canvas') {
        element.getContext = () => ({ translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn() })
        element.toBlob = (callback, type, quality) => {
          encodings.push({ width: element.width, height: element.height, type, quality })
          const size = alwaysOversized || encodings.length === 1 ? 250_001 : 250_000
          callback(new pageWindow.Blob([new Uint8Array(size)], { type }))
        }
      }
      return element
    }

    document.getElementById('open-camera').click()
    await waitFor(() => expect(document.getElementById('camera-state').textContent).toBe('Kamera aktif'), { container: document.body })
    expect(document.getElementById('capture-selfie').disabled).toBe(false)
    document.getElementById('capture-selfie').click()
    if (alwaysOversized) {
      await waitFor(() => expect(document.getElementById('notice').textContent).toContain('250 KB'), { container: document.body })
      expect(encodings).toHaveLength(5)
      expect(document.getElementById('submit-presensi').disabled).toBe(true)
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/submit.php'))).toBe(false)
      return
    }
    await waitFor(() => expect(document.getElementById('location-state').textContent).toBe('GPS siap'), { container: document.body })

    expect(encodings).toEqual([
      { width: 1280, height: 720, type: 'image/jpeg', quality: 0.86 },
      { width: 1024, height: 576, type: 'image/jpeg', quality: 0.78 },
    ])
    expect(document.getElementById('submit-presensi').disabled).toBe(false)
    document.getElementById('submit-presensi').click()
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/submit.php'))).toBe(true), { container: document.body })
    const submitOptions = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/submit.php'))[1]
    const uploadedSelfie = submitOptions.body.get('selfie')
    expect(uploadedSelfie.type).toBe('image/jpeg')
    expect(uploadedSelfie.size).toBe(250_000)
    expect(submitOptions.body.get('destination_type')).toBe('office')
    expect(submitOptions.body.get('destination_id')).toBe(office.id)
  })

  it.each(refreshTriggers)('refreshes the authoritative project on %s', async (_label, trigger) => {
    let currentStatus = { version: 'presensi.status.v1', next_action: 'check_in', active_project: null }
    const fetchMock = vi.fn(async (url) => lifecycleResponse(url) || response(currentStatus))
    const pageWindow = startPage(fetchMock)
    const project = pageWindow.document.getElementById('project')
    await waitFor(() => expect(pageWindow.document.getElementById('action').value).toBe('check_in'), { container: pageWindow.document.body })
    await waitFor(() => expect(project.disabled).toBe(false), { container: pageWindow.document.body })

    const priorStatusCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/status.php')).length
    currentStatus = activeStatus()
    trigger(pageWindow)

    await waitFor(() => expect(pageWindow.document.getElementById('action').value).toBe('check_out'), { container: pageWindow.document.body })
    expect(project.value).toBe(projectA.id)
    expect(project.disabled).toBe(true)
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/status.php')).length).toBeGreaterThan(priorStatusCalls)
    expect(pageWindow.document.getElementById('submit-presensi').querySelector('span').textContent).toBe('Kirim Check-out')
  })
})
