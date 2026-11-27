import { useState, type ReactNode } from 'react'
import { Button, Modal } from './ui'
import { describeError } from '../lib/format'

interface Props {
  title: string
  submitLabel: string
  inputLabel?: string
  focusSubmit?: boolean
  initialName?: string
  children?: ReactNode
  onSubmit: (name: string) => Promise<void>
  onClose: () => void
}

export function ActionDialog({ title, submitLabel, inputLabel = 'Название', focusSubmit, initialName, children, onSubmit, onClose }: Props) {
  const [name, setName] = useState(initialName ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const valid = initialName === undefined || !!name.trim()
  async function submit(): Promise<void> {
    if (!valid || busy) return
    setBusy(true)
    try {
      await onSubmit(name.trim())
      onClose()
    } catch (reason) {
      setError(describeError(reason))
      setBusy(false)
    }
  }
  return (
    <Modal title={title} onClose={onClose} dismissible={!busy} footer={<>
      <Button variant="ghost" disabled={busy} onClick={onClose}>Отмена</Button>
      <Button variant="primary" data-initial-focus={focusSubmit || undefined} disabled={!valid || busy} onClick={() => void submit()}>{submitLabel}</Button>
    </>}>
      {children}
      {initialName !== undefined && <label className="field">{inputLabel}
        <input className="input" value={name} onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void submit() }} />
      </label>}
      {error && <p role="alert">{error}</p>}
    </Modal>
  )
}
