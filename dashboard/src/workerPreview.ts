import { seedFinanceWorkspace, isFinanceWorkspace } from './financeWorkspace'
import { visibleProjectStatus } from './projectStatus'
import { seedStressFinanceWorkspace, STRESS_FIXTURE_STORAGE_KEY, workspaceStorageKey } from './stressFinanceFixture'

function destinations() {
  const key = workspaceStorageKey()
  const raw = localStorage.getItem(key)
  const workspace = raw !== null ? JSON.parse(raw)
    : key === STRESS_FIXTURE_STORAGE_KEY ? seedStressFinanceWorkspace() : seedFinanceWorkspace()
  if (!isFinanceWorkspace(workspace)) throw new Error('Data demo tidak valid.')
  const projects = workspace.projects
    .filter(project => visibleProjectStatus(project.status) === 'active')
    .map(({ id, name, company }) => ({ id, name, company, type: 'project' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'id-ID') || a.company.localeCompare(b.company))
  return [{ type: 'office', id: 'office', name: 'Kantor', company: 'Holla' }, ...projects]
}

if (import.meta.env.DEV) {
  const params = new URLSearchParams(location.search)
  const sessionKey = 'holla.worker.preview.' + (params.has('checkout') ? 'checkout' : 'normal')
  const saved = sessionStorage.getItem(sessionKey)
  let active: ReturnType<typeof destinations>[number] | null = saved !== null
    ? JSON.parse(saved)
    : params.has('checkout') ? destinations()[1] ?? destinations()[0] : null
  let logged = !params.has('login')
  let refreshPending = false
  const session = { csrf: 'demo', capture_token: 'demo' }
  const reply = (payload: object, status = 200) => Response.json(payload, { status })

  // The worker is loaded below only after the offline adapter is installed.
  window.fetch = async (input, options) => {
    const path = String(input).split('?')[0]
    if (path === '/presensi/api/session.php') {
      return reply({ ...session, version: 'presensi.session.v1', authenticated: logged,
        employee: logged ? { name: 'Tim Demo' } : null })
    }
    if (path === '/presensi/api/destinations.php') {
      const places = destinations()
      refreshPending = false
      return reply({ version: 'presensi.destinations.v1', destinations: places, projects: places.slice(1) })
    }
    if (path === '/presensi/api/login.php' || path === '/presensi/api/logout.php') {
      logged = path.endsWith('/login.php')
      return reply(session)
    }
    if (path === '/presensi/api/status.php') {
      if (refreshPending && !active) refreshProjects(false)
      return reply({ version: 'presensi.status.v1', next_action: active ? 'check_out' : 'check_in',
        active_destination: active, active_project: active?.type === 'project' ? active : null })
    }
    if (path === '/presensi/api/submit.php' && options?.body instanceof FormData) {
      const body = options.body
      const action = body.get('action')
      const destination = active ?? destinations().find(item => item.id === body.get('destination_id') && item.type === body.get('destination_type'))
      if (!logged || !destination || action !== (active ? 'check_out' : 'check_in') || destination.id !== body.get('destination_id')) {
        return reply({ error: { message: 'Tujuan berubah. Muat ulang daftar Project.' } }, 409)
      }
      if (params.has('fail')) return reply({ error: { message: 'Pengiriman simulasi gagal.' } }, 422)
      active = action === 'check_in' ? destination : null
      sessionStorage.setItem(sessionKey, JSON.stringify(active))
      return reply({ ...session, record: { action, destination_name: destination.name } })
    }
    throw new Error('Simulasi lokal')
  }

  function refreshProjects(resetSelection: boolean) {
    const select = document.querySelector<HTMLSelectElement>('#project')
    if (!select) return
    const places = destinations()
    refreshPending = false
    const selected = select.value
    const options = places.map(place => {
      const option = new Option(place.type === 'office' ? place.name : place.name + ' · ' + place.company, place.id)
      option.dataset.destinationType = place.type
      return option
    })
    select.replaceChildren(new Option('Pilih Kantor atau Project aktif', ''), ...options)
    select.value = places.some(place => place.id === selected) ? selected : ''
    if (resetSelection && select.value !== selected) select.dispatchEvent(new Event('change'))
  }
  window.addEventListener('storage', event => {
    if (event.key !== workspaceStorageKey() || !logged) return
    // Keep the original destination available until its check-out succeeds.
    if (active) refreshPending = true
    else refreshProjects(true)
  })
  const worker = document.createElement('script')
  worker.src = '/presensi/assets/presensi.js'
  document.head.append(worker)
}
