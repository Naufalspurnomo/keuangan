import { useCallback, useEffect, useRef, useState } from 'react'

import { agentKey, AgentApiError, type AgentApi, type AgentRun, type AgentState } from './agentApi'

const CONVERSATION_KEY = 'hollawall-agent-conversation'
const POLL_MS = 900
const POLL_HIDDEN_MS = 5_000
const POLL_MAX_MS = 8_000

export const isWorking = (run: AgentRun | undefined) => run?.status === 'queued' || run?.status === 'running' || run?.status === 'executing'
const savedActions = (run: AgentRun | undefined) => run?.plans.reduce((sum, plan) => sum + plan.aksi.filter((item) => item.status === 'berhasil').length, 0) ?? 0
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Agent belum bisa dihubungi. Coba lagi sebentar.'

function remember(id: string | null) {
  try { if (id) sessionStorage.setItem(CONVERSATION_KEY, id); else sessionStorage.removeItem(CONVERSATION_KEY) } catch { /* Private mode keeps the conversation in memory only. */ }
}
function remembered() {
  try { return sessionStorage.getItem(CONVERSATION_KEY) } catch { return null }
}

export function useAgentSession(api: AgentApi, onDataChanged?: () => void, active = true) {
  const [state, setState] = useState<AgentState | null>(null)
  const [loadError, setLoadError] = useState('')
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [runs, setRuns] = useState<AgentRun[]>([])
  const [opening, setOpening] = useState(false)
  const [sending, setSending] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [reconnecting, setReconnecting] = useState(false)
  const pendingSend = useRef<{ prompt: string; conversation: string | null; key: string } | null>(null)
  const changed = useRef(onDataChanged)
  changed.current = onDataChanged
  const view = useRef(0)
  const latest = useRef<AgentRun[]>([])
  latest.current = runs

  const refresh = useCallback(async () => {
    try {
      const next = await api.state()
      setState(next)
      setLoadError('')
      return next
    } catch (reason) {
      setLoadError(messageOf(reason))
      return null
    }
  }, [api])

  const put = useCallback((run: AgentRun) => {
    const previous = latest.current.find((item) => item.id === run.id)
    if (savedActions(run) > savedActions(previous)) changed.current?.()
    setRuns((items) => items.some((item) => item.id === run.id) ? items.map((item) => item.id === run.id ? run : item) : [...items, run])
  }, [])

  const open = useCallback(async (id: string | null) => {
    const token = ++view.current
    setConversationId(id)
    remember(id)
    setRuns([])
    setError('')
    setSending(null)
    pendingSend.current = null
    if (!id) { setOpening(false); return }
    setOpening(true)
    try {
      const result = await api.conversation(id)
      if (view.current !== token) return
      if (result.runs.length) setRuns(result.runs)
      else { setConversationId(null); remember(null) }
    } catch (reason) {
      if (view.current === token) setError(messageOf(reason))
    } finally {
      if (view.current === token) setOpening(false)
    }
  }, [api])

  useEffect(() => {
    void refresh().then((next) => {
      const id = next?.active_run?.conversation_id ?? remembered()
      if (next && id) void open(id)
    })
    return () => { view.current += 1 }
  }, [refresh, open])

  const last = runs.at(-1)
  const workingId = isWorking(last) ? last!.id : null
  useEffect(() => {
    if (!active || !workingId) return
    let cancelled = false
    let failures = 0
    let timer: number | undefined
    const tick = async () => {
      try {
        const run = await api.run(workingId)
        if (cancelled) return
        failures = 0
        setReconnecting(false)
        put(run)
        if (!isWorking(run)) { void refresh(); return }
      } catch (reason) {
        if (cancelled) return
        if (reason instanceof AgentApiError && [401, 404].includes(reason.status ?? 0)) { setReconnecting(false); setError(reason.message); return }
        failures += 1
        if (failures > 1) setReconnecting(true)
      }
      timer = window.setTimeout(() => void tick(), Math.min(POLL_MAX_MS, (document.hidden ? POLL_HIDDEN_MS : POLL_MS) * 2 ** Math.min(failures, 4)))
    }
    timer = window.setTimeout(() => void tick(), 350)
    return () => { cancelled = true; window.clearTimeout(timer); setReconnecting(false) }
  }, [active, api, workingId, put, refresh])

  /** Resolves false when nothing was sent, so the composer can keep the text. */
  const send = useCallback(async (prompt: string) => {
    const token = view.current
    if (pendingSend.current?.prompt !== prompt || pendingSend.current.conversation !== conversationId) {
      pendingSend.current = { prompt, conversation: conversationId, key: agentKey() }
    }
    setError('')
    setSending(prompt)
    try {
      const run = await api.start(prompt, conversationId, pendingSend.current.key)
      if (view.current !== token) return true
      pendingSend.current = null
      // Asking for something else replaces a plan that was still waiting.
      setRuns((items) => [...items.map((item): AgentRun => item.status === 'awaiting'
        ? { ...item, status: 'done', plans: item.plans.map((plan) => plan.status === 'menunggu' ? { ...plan, status: 'diganti' } : plan) } : item), run])
      setConversationId(run.conversation_id)
      remember(run.conversation_id)
      void refresh()
      return true
    } catch (reason) {
      if (view.current !== token) return true
      setError(messageOf(reason))
      if (reason instanceof AgentApiError && reason.code === 'agent_busy') void refresh()
      return false
    } finally {
      if (view.current === token) setSending(null)
    }
  }, [api, conversationId, refresh])

  /** Stop, confirm, cancel or retry one run; a stale screen reloads itself. */
  const act = useCallback(async (runId: string, action: () => Promise<AgentRun>) => {
    const token = view.current
    setError('')
    try {
      const run = await action()
      if (view.current === token) put(run)
    } catch (reason) {
      if (view.current !== token) return
      setError(messageOf(reason))
      if (!(reason instanceof AgentApiError) || ['agent_conflict', 'network_error', 'upstream_unavailable'].includes(reason.code)) {
        const run = await api.run(runId).catch(() => null)
        if (run && view.current === token) put(run)
      }
    }
  }, [api, put])

  return { state, loadError, refresh, conversationId, runs, opening, sending, error, setError, reconnecting, open, send, act }
}
