import { useState, type FormEvent } from 'react'
import { ApiError, errorMessage, login, type Login } from './api'
import { Icon } from './Icon'

export function SignIn({ onLogin }: { onLogin: (session: Login) => void }) {
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !secret) return
    setBusy(true)
    setError('')
    try {
      const session = await login(secret)
      setSecret('')
      onLogin(session)
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 401 ? 'The owner credential was not accepted.' : errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  return <section className="login-card panel">
    <div className="login-form">
      <span className="icon-tile"><Icon name="lock" /></span>
      <h2>Sign in to your workspace</h2>
      <p>Use your owner credential to capture thoughts and open your private journal.</p>
      <form onSubmit={submit}>
        <label htmlFor="credential">Owner credential</label>
        <input id="credential" type="password" autoComplete="current-password" value={secret} required onChange={e => setSecret(e.target.value)} />
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'} <Icon name="arrow" /></button>
      </form>
    </div>
    <div className="paper-art" aria-hidden="true"><div className="sheet back"/><div className="sheet front"><i/><b/><b/><b/></div></div>
  </section>
}
