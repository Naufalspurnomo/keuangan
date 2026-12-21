import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/dom'

const page = readFileSync(resolve('../deploy/rumahweb-presensi/presensi/index.php'), 'utf8')
const script = readFileSync(resolve('../deploy/rumahweb-presensi/assets/presensi.js'), 'utf8')
const body = page.match(/<body>([\s\S]*?)<\/body>/i)[1]
const project = { id: 'project-a', name: 'Project A', company: 'Demo', type: 'project' }
const session = { version: 'presensi.session.v1', authenticated: true, employee: { name: 'Demo' }, csrf: 'csrf-test', capture_token: 'capture-test' }
const destinations = { version: 'presensi.destinations.v1', projects: [project], destinations: [project] }

describe('attendance selfie upload', () => {
  let dom
  afterEach(() => dom?.window.close())

  it('waits for a confirmed action after a failed check-out status lookup', async () => {
    dom = new JSDOM('<!doctype html><body>' + body + '</body>', {
      url: 'http://localhost/absen/presensi/', runScripts: 'outside-only',
    })
    const { window } = dom
    const { document } = window
    let failed = false
    window.fetch = async url => {
      if (url.endsWith('/session.php')) return { ok: true, status: 200, json: async () => session }
      if (url.endsWith('/destinations.php')) return { ok: true, status: 200, json: async () => destinations }
      if (!failed) {
        failed = true
        return { ok: false, status: 503, json: async () => ({ error: { message: 'Status tidak tersedia' } }) }
      }
      return { ok: true, json: async () => ({ next_action: 'check_out', active_project: project }) }
    }
    window.eval(script)
    await waitFor(() => expect(document.querySelector('.notice-action')).toBeTruthy(), { container: document.body })
    expect(document.getElementById('project').disabled).toBe(true)
    expect(document.getElementById('action-badge').textContent).not.toBe('CHECK-IN')
    expect(document.getElementById('submit-presensi').disabled).toBe(true)
    document.querySelector('.notice-action').click()
    await waitFor(() => expect(document.getElementById('action').value).toBe('check_out'), { container: document.body })
    expect(document.getElementById('project').disabled).toBe(true)
    expect(document.getElementById('project').value).toBe(project.id)
  })

  async function start(action, sizes, portrait = false) {
    dom = new JSDOM('<!doctype html><body>' + body + '</body>', {
      url: 'http://localhost/absen/presensi/',
      runScripts: 'outside-only',
    })
    const { window } = dom
    const { document } = window
    const find = id => document.getElementById(id)
    const until = callback => waitFor(callback, { container: document.body })
    const response = payload => ({ ok: true, json: async () => payload })
    const submitted = []
    let active = action === 'check_out'
    window.fetch = async (url, options) => {
      if (url.endsWith('/session.php')) return response(session)
      if (url.endsWith('/destinations.php')) return response(active ? { ...destinations, projects: [], destinations: [] } : destinations)
      if (url.endsWith('/submit.php')) {
        submitted.push(options.body)
        active = !active
        return response({ record: { action, project_name: project.name } })
      }
      return response({ next_action: active ? 'check_out' : 'check_in', active_project: active ? project : null })
    }

    const video = find('camera')
    Object.defineProperties(video, {
      videoWidth: { value: portrait ? 2160 : 3840 },
      videoHeight: { value: portrait ? 3840 : 2160 },
      readyState: { value: 2 },
    })
    video.play = async () => {}
    window.requestAnimationFrame = callback => callback()
    Object.defineProperty(window.navigator, 'mediaDevices', {
      value: { getUserMedia: async () => ({ getTracks: () => [] }) },
    })
    Object.defineProperty(window.navigator, 'geolocation', {
      value: { getCurrentPosition: done => done({ coords: { latitude: 1, longitude: 2, accuracy: 10 } }) },
    })
    window.URL.createObjectURL = () => 'blob:preview'
    window.URL.revokeObjectURL = vi.fn()
    const drawImage = vi.fn()
    const attempts = []
    window.HTMLCanvasElement.prototype.getContext = () => ({ translate() {}, scale() {}, drawImage })
    window.HTMLCanvasElement.prototype.toBlob = function (callback, type) {
      attempts.push([this.width, this.height])
      const size = sizes.shift()
      callback(size ? new window.Blob([new Uint8Array(size)], { type }) : null)
    }

    window.eval(script)
    const select = find('project')
    await until(() => expect(action === 'check_out' ? select.value === project.id : !select.disabled).toBe(true))
    if (active) {
      expect(select.disabled).toBe(true)
      expect(find('action-badge').textContent).toBe('CHECK-OUT')
    } else {
      select.value = project.id
      select.dispatchEvent(new window.Event('change'))
    }
    find('open-camera').click()
    await until(() => expect(find('capture-selfie').disabled).toBe(false))
    find('capture-selfie').click()
    return { find, until, attempts, submitted, drawImage, video }
  }

  it.each(['check_in', 'check_out'])('sends exactly 250,000 bytes after retrying the same frame for %s', async action => {
    const portrait = action === 'check_out'
    const { find, until, attempts, submitted, drawImage, video } = await start(action, [250_001, 250_000], portrait)
    await until(() => expect(find('submit-presensi').disabled).toBe(false))
    expect(attempts).toEqual(portrait ? [[720, 1280], [576, 1024]] : [[1280, 720], [1024, 576]])
    expect(drawImage.mock.calls.filter(([source]) => source === video)).toHaveLength(1)
    find('submit-presensi').click()
    await until(() => expect(submitted).toHaveLength(1))
    expect(submitted[0].get('action')).toBe(action)
    expect(submitted[0].get('destination_type')).toBe('project')
    expect(submitted[0].get('destination_id')).toBe(project.id)
    expect(submitted[0].get('selfie').size).toBe(250_000)
    expect(submitted[0].get('selfie').type).toBe('image/jpeg')
    await until(() => expect(find('action').value).toBe(portrait ? 'check_in' : 'check_out'))
    expect(find('submit-presensi').disabled).toBe(true)
    expect(find('selfie-preview').hidden).toBe(true)
    expect(find('capture-selfie').hidden).toBe(true)
  })

  it('keeps check-out open for a retake if every encoding exceeds 250 KB', async () => {
    const { find, until, attempts, submitted } = await start('check_out', [...Array(5).fill(250_001), 198_500], true)
    await until(() => expect(find('notice').textContent).toContain('250 KB'))
    expect(attempts).toHaveLength(5)
    expect(find('location-state').textContent).not.toBe('GPS gagal')
    expect(find('submit-presensi').disabled).toBe(true)
    expect(find('project').disabled).toBe(true)
    expect(submitted).toHaveLength(0)
    find('capture-selfie').click()
    await until(() => expect(find('submit-presensi').disabled).toBe(false))
    find('submit-presensi').click()
    await until(() => expect(submitted).toHaveLength(1))
    expect(submitted[0].get('action')).toBe('check_out')
    expect(submitted[0].get('selfie').size).toBe(198_500)
  })
})
