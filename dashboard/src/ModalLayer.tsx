import type { MouseEventHandler, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useRouteActivity } from './RouteActivity'

/** Satu lapisan untuk semua dialog. Selalu di tingkat atas supaya latar gelapnya menutup seluruh layar. */
export default function ModalLayer({ className = 'modal-backdrop', onMouseDown, children }: {
  className?: 'modal-backdrop' | 'finance-modal-backdrop' | 'delete-dialog-backdrop'
  onMouseDown?: MouseEventHandler<HTMLDivElement>
  children: ReactNode
}) {
  const active = useRouteActivity()
  if (!active) return null
  return createPortal(
    <div className={className} role="presentation" onMouseDown={onMouseDown}>{children}</div>,
    document.querySelector('.app-shell') ?? document.body,
  )
}
