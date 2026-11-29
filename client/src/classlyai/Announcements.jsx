import { useEffect, useState } from 'react'
import { PiTrash } from 'react-icons/pi'
import { Link } from 'react-router-dom'
import { request, useResource } from './api.js'
import { ResourceFeedback } from './components.jsx'

const base = courseSlug => `/courses/${encodeURIComponent(courseSlug)}`
const when = value => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

export default function Announcements({ courseSlug, onSeen }) {
  const [version, setVersion] = useState(0)
  const resource = useResource(`${base(courseSlug)}/announcements?v=${version}`)
  const [draft, setDraft] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [state, setState] = useState({ pending: false, error: null })
  const data = resource.data
  const fresh = data?.unread ?? 0
  const instructor = data?.role === 'instructor'

  // Mark the course as read once its announcements have been shown. The fetched count still says how many were new.
  useEffect(() => {
    if (!data || data.unread === 0) return
    request(`${base(courseSlug)}/announcements/seen`, { method: 'POST', body: {} }).then(onSeen).catch(() => {})
  }, [data, courseSlug, onSeen])

  async function post(event) {
    event.preventDefault()
    setState({ pending: true, error: null })
    try {
      await request(`${base(courseSlug)}/announcements`, { method: 'POST', body: { body: draft } })
      setDraft('')
      setState({ pending: false, error: null })
      setVersion(value => value + 1)
    } catch (failure) {
      setState({ pending: false, error: failure.message })
    }
  }

  async function remove(id) {
    try {
      await request(`${base(courseSlug)}/announcements/${id}`, { method: 'DELETE' })
      setVersion(value => value + 1)
    } catch (failure) {
      setState({ pending: false, error: failure.message })
    }
  }

  if (!data && !resource.loading && !resource.error) return null
  const items = data?.announcements ?? []
  const visible = showAll ? items : items.slice(0, 4)
  if (data && !instructor && items.length === 0) return null

  return (
    <section className="announcements" aria-labelledby="announcements-heading">
      <h2 id="announcements-heading">Announcements</h2>
      <ResourceFeedback resource={resource} label="Loading announcements…" orbSize={40} />
      {instructor && (
        <form className="announce-form" onSubmit={post}>
          <label htmlFor="announcement-body">Tell your students something</label>
          <textarea id="announcement-body" rows="2" value={draft} maxLength={1000} required onChange={event => setDraft(event.target.value)} />
          <div className="editor-actions">
            <button className="secondary-button" type="submit" disabled={state.pending || !draft.trim()}>{state.pending ? 'Posting…' : 'Post'}</button>
            <span className="muted">{draft.length} / 1000</span>
          </div>
          {state.error && <p className="form-error" role="alert">{state.error}</p>}
        </form>
      )}
      <ul className="announcement-list">
        {visible.map((item, index) => (
          <li key={item.id} data-fresh={index < fresh} data-kind={item.kind}>
            <p>{item.body}</p>
            <div className="announcement-meta">
              <span>{item.authorName} · {when(item.createdAt)}</span>
              {item.lessonSlug && <Link to={`${base(courseSlug)}/lessons/${encodeURIComponent(item.lessonSlug)}`}>Open the lesson</Link>}
              {index < fresh && <b className="new-tag">New</b>}
              {instructor && <button type="button" className="icon-button" aria-label="Delete this announcement" onClick={() => remove(item.id)}><PiTrash aria-hidden="true" /></button>}
            </div>
          </li>
        ))}
      </ul>
      {items.length > 4 && !showAll && <button type="button" className="text-button" onClick={() => setShowAll(true)}>Show earlier announcements ({items.length - 4})</button>}
    </section>
  )
}
