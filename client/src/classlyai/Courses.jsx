import { useState } from 'react'
import { PiArrowLeft, PiArrowRight, PiCopy, PiPlus, PiTrash } from 'react-icons/pi'
import { Link, useNavigate } from 'react-router-dom'
import { request, useResource } from './api.js'
import { ResourceFeedback } from './components.jsx'

const base = courseSlug => `/courses/${encodeURIComponent(courseSlug)}`

export function NewCourse({ onCreated }) {
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [state, setState] = useState({ pending: false, error: null })

  async function create(event) {
    event.preventDefault()
    setState({ pending: true, error: null })
    try {
      const { course } = await request('/courses', { method: 'POST', body: { title, summary } })
      onCreated()
      navigate(base(course.slug))
    } catch (failure) {
      setState({ pending: false, error: failure.message })
    }
  }

  return (
    <section className="content-page editor-page">
      <Link className="back-link" to="/"><PiArrowLeft aria-hidden="true" /> My courses</Link>
      <h1>Create a course</h1>
      <p className="page-description">You become its instructor. Students join with a code you can share, and you can rotate the code at any time.</p>
      <form className="editor-form" onSubmit={create}>
        <div className="editor-fields">
          <label htmlFor="course-title">Course title</label>
          <input id="course-title" value={title} maxLength={120} required onChange={event => setTitle(event.target.value)} />
          <label htmlFor="course-summary">Summary <span>optional, one or two sentences</span></label>
          <textarea id="course-summary" rows="3" value={summary} maxLength={300} onChange={event => setSummary(event.target.value)} />
        </div>
        <div className="editor-actions">
          <button className="primary-button" type="submit" disabled={state.pending || !title.trim()}>{state.pending ? 'Creating…' : 'Create course'}</button>
        </div>
        {state.error && <p className="form-error" role="alert">{state.error}</p>}
      </form>
    </section>
  )
}

export function JoinCourse({ onJoined }) {
  const navigate = useNavigate()
  const [code, setCode] = useState('')
  const [state, setState] = useState({ pending: false, error: null })

  async function join(event) {
    event.preventDefault()
    setState({ pending: true, error: null })
    try {
      const { course } = await request('/courses/join', { method: 'POST', body: { code } })
      onJoined()
      navigate(base(course.slug))
    } catch (failure) {
      setState({ pending: false, error: failure.message })
    }
  }

  return (
    <form className="join-course" onSubmit={join}>
      <label htmlFor="join-code">Join a course with a code</label>
      <div className="join-row">
        <input id="join-code" value={code} maxLength={12} autoComplete="off" spellCheck="false" placeholder="ABCD-2345" required onChange={event => setCode(event.target.value)} />
        <button className="secondary-button" type="submit" disabled={state.pending || !code.trim()}>{state.pending ? 'Joining…' : 'Join'} <PiArrowRight aria-hidden="true" /></button>
      </div>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
    </form>
  )
}

export function AddLesson({ courseSlug }) {
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [state, setState] = useState({ pending: false, error: null })

  async function add(event) {
    event.preventDefault()
    setState({ pending: true, error: null })
    try {
      const { lesson } = await request(`${base(courseSlug)}/lessons`, { method: 'POST', body: { title } })
      navigate(`${base(courseSlug)}/lessons/${encodeURIComponent(lesson.slug)}/editor`)
    } catch (failure) {
      setState({ pending: false, error: failure.message })
    }
  }

  return (
    <form className="add-lesson" onSubmit={add}>
      <label htmlFor="new-lesson-title">Add a lesson</label>
      <div className="join-row">
        <input id="new-lesson-title" value={title} maxLength={160} placeholder="Lesson title" required onChange={event => setTitle(event.target.value)} />
        <button className="secondary-button" type="submit" disabled={state.pending || !title.trim()}><PiPlus aria-hidden="true" /> {state.pending ? 'Adding…' : 'Add'}</button>
      </div>
      <p className="muted">New lessons start as drafts. Write it in the editor, then publish.</p>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
    </form>
  )
}

export function MembersPanel({ courseSlug }) {
  const [version, setVersion] = useState(0)
  const resource = useResource(`${base(courseSlug)}/members?v=${version}`)
  const [state, setState] = useState({ error: null, copied: false })
  const data = resource.data

  async function act(path, options) {
    setState({ error: null, copied: false })
    try {
      await request(path, options)
      setVersion(value => value + 1)
    } catch (failure) {
      setState({ error: failure.message, copied: false })
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(data.joinCode)
      setState({ error: null, copied: true })
    } catch {
      setState({ error: 'Copy failed. Select the code and copy it by hand.', copied: false })
    }
  }

  return (
    <section className="members-panel" aria-labelledby="members-heading">
      <h2 id="members-heading">People</h2>
      <ResourceFeedback resource={resource} label="Loading members…" orbSize={40} />
      {data && (
        <>
          <div className="join-code">
            <span className="small-label">Join code</span>
            {data.joinCode
              ? <><strong aria-label={`Join code ${data.joinCode.split('').join(' ')}`}>{data.joinCode.slice(0, 4)} {data.joinCode.slice(4)}</strong>
                <button type="button" className="text-button" onClick={copy}><PiCopy aria-hidden="true" /> {state.copied ? 'Copied' : 'Copy'}</button></>
              : <span className="muted">No code yet.</span>}
            <button type="button" className="text-button" onClick={() => act(`${base(courseSlug)}/join-code`, { method: 'POST', body: {} })}>{data.joinCode ? 'New code' : 'Create a code'}</button>
          </div>
          <ul className="member-list">
            {data.members.map(member => (
              <li key={member.id}>
                <span><strong>{member.displayName}</strong><small>{member.email}</small>
                  {data.youAreOwner && !member.isOwner && <button type="button" className="text-button role-action" onClick={() => act(`${base(courseSlug)}/members/${member.id}/role`, { method: 'PUT', body: { role: member.role === 'student' ? 'instructor' : 'student' } })}>{member.role === 'student' ? 'Make co-teacher' : 'Make student'}</button>}
                </span>
                <span className="lesson-status">{member.isOwner ? 'Owner' : member.role === 'instructor' ? 'Co-teacher' : 'Student'}</span>
                {member.role === 'student'
                  ? <button type="button" className="icon-button" aria-label={`Remove ${member.displayName}`} onClick={() => act(`${base(courseSlug)}/members/${member.id}`, { method: 'DELETE' })}><PiTrash aria-hidden="true" /></button>
                  : <span />}
              </li>
            ))}
          </ul>
          {data.members.length === 1 && <p className="muted">Share the code so students can join. A new code stops further joins without removing anyone.</p>}
        </>
      )}
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
    </section>
  )
}

export function ProgressPanel({ courseSlug }) {
  const resource = useResource(`${base(courseSlug)}/progress`)
  const students = resource.data?.students
  const percent = (earned, possible) => (possible ? `${Math.round((earned / possible) * 100)}%` : '–')

  return (
    <section className="progress-panel" aria-labelledby="progress-heading">
      <h2 id="progress-heading">Progress</h2>
      <ResourceFeedback resource={resource} label="Loading progress…" orbSize={40} />
      {students?.length === 0 && <p className="muted">Progress appears here once students join.</p>}
      {students?.length > 0 && (
        <table className="progress-table">
          <thead><tr><th scope="col">Student</th><th scope="col">Lessons</th><th scope="col">Quiz</th><th scope="col">Assignments</th><th scope="col">Last active</th></tr></thead>
          <tbody>
            {students.map(student => (
              <tr key={student.id}>
                <th scope="row"><strong>{student.displayName}</strong><small>{student.email}</small></th>
                <td data-label="Lessons">{student.lessonsCompleted} of {student.lessonsTotal}</td>
                <td data-label="Quiz">{percent(student.quizEarned, student.quizPossible)}</td>
                <td data-label="Assignments">{student.assignmentsSubmitted} of {student.assignmentsTotal}{student.pointsPossible ? ` · ${student.pointsEarned}/${student.pointsPossible} pts` : ''}</td>
                <td data-label="Last active">{student.lastActive ? new Date(student.lastActive).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : 'Not yet'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

export function DeleteCourse({ courseSlug, title, onDeleted }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [state, setState] = useState({ pending: false, error: null })

  async function remove(event) {
    event.preventDefault()
    setState({ pending: true, error: null })
    try {
      await request(base(courseSlug), { method: 'DELETE', body: { confirm: typed } })
      onDeleted()
      navigate('/')
    } catch (failure) {
      setState({ pending: false, error: failure.message })
    }
  }

  if (!open) return <div className="danger-zone"><button type="button" className="text-button" onClick={() => setOpen(true)}>Delete this course…</button></div>
  return (
    <form className="danger-zone danger-open" onSubmit={remove}>
      <p><strong>This removes the course, its lessons, quizzes, notes, assignments, chats and every student’s progress.</strong> It cannot be undone.</p>
      <label htmlFor="confirm-title">Type “{title}” to confirm</label>
      <div className="join-row">
        <input id="confirm-title" value={typed} autoComplete="off" onChange={event => setTyped(event.target.value)} />
        <button className="secondary-button danger-button" type="submit" disabled={state.pending || typed.trim() !== title}>{state.pending ? 'Deleting…' : 'Delete course'}</button>
      </div>
      <button type="button" className="text-button" onClick={() => { setOpen(false); setTyped(''); setState({ pending: false, error: null }) }}>Cancel</button>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
    </form>
  )
}

export function DeleteLesson({ lessonPath }) {
  const navigate = useNavigate()
  const [armed, setArmed] = useState(false)
  const [state, setState] = useState({ pending: false, error: null })

  async function remove() {
    setState({ pending: true, error: null })
    try {
      await request(lessonPath, { method: 'DELETE' })
      navigate(lessonPath.split('/lessons/')[0])
    } catch (failure) {
      setState({ pending: false, error: failure.message })
      setArmed(false)
    }
  }

  return (
    <span className="delete-lesson">
      {armed
        ? <><button type="button" className="secondary-button danger-button" disabled={state.pending} onClick={remove}>{state.pending ? 'Deleting…' : 'Yes, delete this lesson'}</button>
          <button type="button" className="text-button" onClick={() => setArmed(false)}>Keep it</button></>
        : <button type="button" className="text-button" onClick={() => setArmed(true)}><PiTrash aria-hidden="true" /> Delete lesson</button>}
      {state.error && <span className="form-error" role="alert"> {state.error}</span>}
    </span>
  )
}
