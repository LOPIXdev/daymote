import { useId, useLayoutEffect, useRef } from 'react'

export function ConfirmDialog({ title, description, confirm, cancel = 'Cancel', busy = false, disabled = false,
  error, onConfirm, onCancel }: {
  title: string, description: string, confirm: string, cancel?: string, busy?: boolean, disabled?: boolean,
  error?: string, onConfirm: () => void, onCancel: () => void,
}) {
  const titleId = useId()
  const descriptionId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const previous = document.activeElement
    const element = dialog.current!
    element.showModal()
    cancelButton.current?.focus()
    return () => {
      element.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  return <dialog className="confirm-dialog panel" ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); if (!busy) onCancel() }}>
    <h2 id={titleId}>{title}</h2><p id={descriptionId}>{description}</p>
    {error && <p role="alert">{error}</p>}
    <div className="entry-actions">
      <button className="outlined" ref={cancelButton} disabled={busy} onClick={onCancel}>{cancel}</button>
      <button className="danger" disabled={busy || disabled} onClick={onConfirm}>{confirm}</button>
    </div>
  </dialog>
}
