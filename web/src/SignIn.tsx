import { useState, type FormEvent } from 'react'
import { ApiError, errorMessage, login, type Login } from './api'
import { art } from './diary/art'
import { Icon } from './Icon'

/** The first page of a private diary: a closed cover with a paper tag tied to its strap. */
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
  return <section className="login-scene" aria-label="Sign in">
    <div className="login-cover" aria-hidden="true"><img src={art.cover} alt="" width="992" height="1411" decoding="async"/></div>
    <form className="login-tag" onSubmit={submit}>
      <p className="whisper">This diary is private.</p>
      <h2>Sign in to your workspace</h2>
      <p className="lede">Use your owner credential to capture thoughts and open your private journal.</p>
      <label htmlFor="credential">Owner credential</label>
      <input id="credential" type="password" autoComplete="current-password" value={secret} required onChange={e => setSecret(e.target.value)} />
      {error && <p role="alert">{error}</p>}
      <button className="primary stamp-button" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'} <Icon name="arrow" /></button>
      <p className="tiny"><Icon name="lock"/> Only the owner credential opens this diary. Entries are kept on your Daymote server.</p>
      <aside className="demo-stub" aria-label="Demo, coming soon">
        <span className="demo-perf" aria-hidden="true"/>
        <div className="demo-copy">
          <b>Enter the demo</b>
          <span>60-minute temporary session</span>
          <small>No account needed. Your changes are temporary.</small>
        </div>
        <span className="demo-soon">Coming soon</span>
      </aside>
    </form>
  </section>
}
