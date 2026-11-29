import { useEffect, useRef, useState } from 'react'
import { PiArrowRight } from 'react-icons/pi'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { request } from './api.js'
import { Brand } from './components.jsx'
import SignInScene from './SignInScene.jsx'

export function AuthShell({ title, lead, children }) {
  return (
    <main className="sign-in">
      <div className="sign-in-content">
        <Brand />
        <div className="sign-in-main">
          <h1>{title}</h1>
          {lead && <p>{lead}</p>}
          {children}
        </div>
      </div>
      <SignInScene />
    </main>
  )
}

// Asks for a reset link. The reply is the same whether or not the address has an account.
export function ForgotForm({ onBack }) {
  const [email, setEmail] = useState('')
  const [state, setState] = useState({ pending: false, error: null, message: null })

  async function submit(event) {
    event.preventDefault()
    setState({ pending: true, error: null, message: null })
    try {
      const { message } = await request('/auth/forgot-password', { method: 'POST', body: { email } })
      setState({ pending: false, error: null, message })
    } catch (failure) {
      setState({ pending: false, error: failure.message, message: null })
    }
  }

  return (
    <>
      <form onSubmit={submit} className="sign-in-form">
        <label htmlFor="email">Email address</label>
        <input id="email" type="email" name="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required />
        {state.error && <p className="form-error" role="alert">{state.error}</p>}
        {state.message && <p className="form-note" role="status">{state.message}</p>}
        <button className="primary-button" type="submit" disabled={state.pending}>{state.pending ? 'Sending…' : 'Send the reset link'}<PiArrowRight aria-hidden="true" /></button>
      </form>
      <button type="button" className="text-button switch-mode" onClick={onBack}>Back to sign in</button>
    </>
  )
}

// The link carries the token. It is read once and removed from the address bar.
function useLinkToken() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [token] = useState(() => params.get('token') ?? '')
  useEffect(() => { navigate(pathname, { replace: true }) }, [navigate, pathname])
  return token
}

export function ResetPassword() {
  const token = useLinkToken()
  const [password, setPassword] = useState('')
  const [state, setState] = useState({ pending: false, error: null, done: false })

  async function submit(event) {
    event.preventDefault()
    setState({ pending: true, error: null, done: false })
    try {
      await request('/auth/reset-password', { method: 'POST', body: { token, password } })
      setState({ pending: false, error: null, done: true })
    } catch (failure) {
      setState({ pending: false, error: failure.message, done: false })
    }
  }

  return (
    <AuthShell title={<>Choose a new <em>password.</em></>} lead="Every device signed in to your account will be signed out.">
      {state.done ? (
        <p className="form-note" role="status">Password changed. <Link to="/" reloadDocument>Sign in with it</Link>.</p>
      ) : (
        <form onSubmit={submit} className="sign-in-form">
          <label htmlFor="new-password">New password<span className="field-hint"> at least 12 characters</span></label>
          <input id="new-password" type="password" name="new-password" autoComplete="new-password" minLength={12} value={password} onChange={event => setPassword(event.target.value)} required />
          {state.error && <p className="form-error" role="alert">{state.error}</p>}
          <button className="primary-button" type="submit" disabled={state.pending || !token}>{state.pending ? 'Saving…' : 'Change password'}<PiArrowRight aria-hidden="true" /></button>
          {!token && <p className="form-error" role="alert">This link is missing its code. Open the link from your email again.</p>}
        </form>
      )}
    </AuthShell>
  )
}

export function VerifyEmail() {
  const token = useLinkToken()
  const started = useRef(false)
  const [state, setState] = useState(token ? { status: 'working' } : { status: 'failed', message: 'This link is missing its code. Open the link from your email again.' })

  useEffect(() => {
    if (!token || started.current) return
    started.current = true
    request('/auth/verify-email', { method: 'POST', body: { token } })
      .then(() => setState({ status: 'done' }))
      .catch(failure => setState({ status: 'failed', message: failure.message }))
  }, [token])

  return (
    <AuthShell title={state.status === 'done' ? <>Email <em>confirmed.</em></> : <>Confirming your <em>email.</em></>}>
      {state.status === 'working' && <p role="status">One moment…</p>}
      {state.status === 'done' && <p className="form-note" role="status">Your address is confirmed. <Link to="/" reloadDocument>Continue to your courses</Link>.</p>}
      {state.status === 'failed' && <p className="form-error" role="alert">{state.message} <Link to="/" reloadDocument>Go to sign in</Link>.</p>}
    </AuthShell>
  )
}

// Shown in the workspace until the signed-in account has confirmed its address.
export function VerifyNotice({ email }) {
  const [state, setState] = useState({ pending: false, message: null, error: null })

  async function resend() {
    setState({ pending: true, message: null, error: null })
    try {
      await request('/auth/resend-verification', { method: 'POST', body: {} })
      setState({ pending: false, message: 'A new link is on its way.', error: null })
    } catch (failure) {
      setState({ pending: false, message: null, error: failure.message })
    }
  }

  return (
    <div className="verify-notice" role="status">
      <span>Confirm <b>{email}</b> to unlock everything. Use the link we sent.</span>
      <button type="button" className="text-button" onClick={resend} disabled={state.pending}>{state.pending ? 'Sending…' : 'Send it again'}</button>
      {state.message && <span className="verify-notice-result">{state.message}</span>}
      {state.error && <span className="verify-notice-result form-error" role="alert">{state.error}</span>}
    </div>
  )
}
