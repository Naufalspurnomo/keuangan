import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'

export type NotificationKind = 'success' | 'error' | 'warning' | 'info'
export type NotificationOptions = {
  source?: string
  duration?: number
  persistent?: boolean
}

type Notification = NotificationOptions & { id: number; message: string; kind: NotificationKind }
export type Notify = (message: string, kind?: NotificationKind, options?: string | NotificationOptions) => void

const MAX_NOTIFICATIONS = 3
const DEFAULT_DURATION: Record<NotificationKind, number> = {
  success: 3600,
  info: 4500,
  warning: 6000,
  error: 8000,
}

const NotificationContext = createContext<{ notify: Notify; clearSource: (source: string) => void }>({
  notify: () => undefined,
  clearSource: () => undefined,
})

export function useNotification() { return useContext(NotificationContext).notify }
export function useClearNotificationSource() { return useContext(NotificationContext).clearSource }

/** Untuk error global tanpa padanan inline. Error form/loading sebaiknya tetap ditampilkan di konteks asal. */
export function useNotificationError(message: string) {
  const { notify, clearSource } = useContext(NotificationContext)
  const source = useId()
  useEffect(() => {
    if (!message) return
    notify(message, 'error', { source })
    return () => clearSource(source)
  }, [message, notify, clearSource, source])
}

function NotificationItem({ item, dismiss }: { item: Notification; dismiss: (id: number) => void }) {
  const timer = useRef<number | undefined>(undefined)
  const remaining = useRef(item.duration ?? DEFAULT_DURATION[item.kind])
  const startedAt = useRef(0)
  const hovering = useRef(false)
  const focusWithin = useRef(false)
  const persistent = item.persistent === true

  const pause = useCallback(() => {
    if (persistent || timer.current === undefined) return
    window.clearTimeout(timer.current)
    timer.current = undefined
    remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current))
  }, [persistent])
  const schedule = useCallback(() => {
    if (persistent || timer.current !== undefined) return
    startedAt.current = Date.now()
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      dismiss(item.id)
    }, remaining.current)
  }, [dismiss, item.id, persistent])
  const resume = useCallback(() => {
    if (!hovering.current && !focusWithin.current) schedule()
  }, [schedule])

  useEffect(() => {
    remaining.current = item.duration ?? DEFAULT_DURATION[item.kind]
    schedule()
    return () => {
      window.clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [item.duration, item.kind, schedule])

  const Icon = item.kind === 'success' ? CheckCircle2
    : item.kind === 'error' ? AlertCircle
      : item.kind === 'warning' ? AlertTriangle
        : Info
  const urgent = item.kind === 'error' || item.kind === 'warning'
  const label = item.kind === 'success' ? 'Perubahan dikonfirmasi'
    : item.kind === 'error' ? 'Perlu ditangani'
      : item.kind === 'warning' ? 'Perlu diperiksa'
        : 'Pembaruan'

  return <div
    className={`app-notification ${item.kind}`}
    role={urgent ? 'alert' : 'status'}
    aria-live={urgent ? 'assertive' : 'polite'}
    aria-atomic="true"
    onMouseEnter={() => { hovering.current = true; pause() }}
    onMouseLeave={() => { hovering.current = false; resume() }}
    onFocusCapture={() => { focusWithin.current = true; pause() }}
    onBlurCapture={(event) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      focusWithin.current = false
      resume()
    }}
    onKeyDown={(event) => { if (event.key === 'Escape') dismiss(item.id) }}
  >
    <Icon className="app-notification-icon" size={21} aria-hidden="true" />
    <div className="app-notification-body">
      <span>{label}</span>
      <p>{item.message}</p>
    </div>
    <button type="button" aria-label="Tutup notifikasi" onClick={() => dismiss(item.id)}><X size={18} aria-hidden="true" /></button>
  </div>
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Notification[]>([])
  const nextId = useRef(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const notify = useCallback<Notify>((rawMessage, kind = 'info', rawOptions) => {
    const message = rawMessage.trim()
    if (!message || !mounted.current) return
    const options = typeof rawOptions === 'string' ? { source: rawOptions } : rawOptions ?? {}
    setItems((current) => {
      const remaining = current.filter((item) => {
        if (options.source && item.source === options.source) return false
        return item.message !== message || item.kind !== kind
      })
      const next: Notification = { id: ++nextId.current, message, kind, ...options }
      const stacked = [...remaining, next]
      while (stacked.length > MAX_NOTIFICATIONS) {
        const removable = stacked.findIndex((item) => !item.persistent)
        stacked.splice(removable >= 0 ? removable : 0, 1)
      }
      return stacked
    })
  }, [])
  const dismiss = useCallback((id: number) => {
    if (mounted.current) setItems((current) => current.filter((item) => item.id !== id))
  }, [])
  const clearSource = useCallback((source: string) => {
    if (mounted.current) setItems((current) => current.filter((item) => item.source !== source))
  }, [])

  return <NotificationContext.Provider value={{ notify, clearSource }}>
    {children}
    <section className="app-notifications" aria-label="Notifikasi">
      {items.map((item) => <NotificationItem key={item.id} item={item} dismiss={dismiss} />)}
    </section>
  </NotificationContext.Provider>
}
