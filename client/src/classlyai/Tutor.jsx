import { useEffect, useRef, useState } from 'react'
import { PiArrowRight, PiBookOpen, PiPaperPlaneTilt, PiTrash, PiX } from 'react-icons/pi'
import { request, useResource } from './api.js'
import OrbLoader from './OrbLoader.jsx'

function RetrievalDetails({ trace }) {
  const entries = [
    ['Mode', trace.mode],
    ['Search', trace.strategy],
    ['Vector engine', trace.vectorEngine],
    ['Passages considered', trace.passages?.length],
    ...[
      ['Retrieval time', trace.timingsMs?.retrieval],
      ['Answer time', trace.timingsMs?.generation],
      ['Total time', trace.timingsMs?.total],
    ].map(([label, duration]) => [label, Number.isFinite(duration) ? `${Math.round(duration)} ms` : undefined]),
  ]

  return (
    <details className="tutor-trace">
      <summary>Retrieval details</summary>
      <dl>
        {entries.filter(([, value]) => value !== undefined && value !== null).map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
    </details>
  )
}

function EvidenceDialog({ courseSlug, citation, onClose }) {
  const dialog = useRef(null)
  const closeButton = useRef(null)
  const source = useResource(`/courses/${encodeURIComponent(courseSlug)}/citations/${encodeURIComponent(citation.id)}`)
  const passage = source.data?.citation
  const markdown = passage?.markdown
  const start = passage?.startOffset
  const end = passage?.endOffset
  const hasExactExcerpt = typeof markdown === 'string' && Number.isInteger(start) && Number.isInteger(end)
    && start >= 0 && end > start && end <= markdown.length && markdown.slice(start, end) === passage.excerpt

  useEffect(() => {
    const modal = dialog.current
    const previous = document.activeElement
    modal.showModal()
    closeButton.current.focus()
    return () => {
      if (modal.open) modal.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])

  return (
    <dialog
      ref={dialog}
      className="evidence-dialog"
      aria-labelledby="evidence-title"
      onCancel={event => { event.preventDefault(); onClose() }}
    >
      <div className="dialog-header">
        <span className="small-label"><PiBookOpen aria-hidden="true" /> Source passage</span>
        <button ref={closeButton} type="button" className="icon-button" onClick={onClose} aria-label="Close source"><PiX aria-hidden="true" /></button>
      </div>
      <h2 id="evidence-title">{passage?.lessonTitle || citation.lessonTitle}</h2>
      {source.loading && <p role="status" className="muted">Loading the published source…</p>}
      {source.error && (
        <div className="inline-feedback" role="alert">
          <p>{source.error.message}</p>
          <button type="button" className="text-button" onClick={source.retry}>Retry</button>
        </div>
      )}
      {passage && (
        <>
          {passage.section && <p className="muted">{passage.section}</p>}
          <div className="source-text">
            {hasExactExcerpt && <span>{markdown.slice(Math.max(0, start - 240), start)}</span>}
            <mark>{hasExactExcerpt ? markdown.slice(start, end) : passage.excerpt}</mark>
            {hasExactExcerpt && <span>{markdown.slice(end, end + 240)}</span>}
          </div>
        </>
      )}
    </dialog>
  )
}

function Exchange({ item, onCite }) {
  const { question, answer } = item
  const citations = answer.citations ?? []
  return (
    <div className="exchange">
      <p className="question">{question}</p>
      {answer.status === 'insufficient_evidence' && <p>The published lessons don’t give enough evidence to answer that question.</p>}
      {answer.status === 'answered' && answer.claims?.map((claim, index) => (
        <p key={index} className="claim">
          {claim.text}
          {claim.citationIds?.map(id => {
            const position = citations.findIndex(source => source.id === id)
            if (position < 0) return null
            const source = citations[position]
            return <button key={id} className="citation-button" type="button" onClick={() => onCite(source)} aria-label={`Open source ${position + 1}, ${source.lessonTitle}`}>{position + 1}</button>
          })}
        </p>
      ))}
      {citations.length > 0 && (
        <div className="tutor-sources">
          <h3 className="small-label">Sources</h3>
          {citations.map((source, index) => (
            <button key={source.id} type="button" onClick={() => onCite(source)} className="source-link">
              <span className="source-number">{index + 1}</span>
              <span className="source-name">
                {source.section || source.lessonTitle}
                {Number.isFinite(source.relevance) && (
                  <span className="source-meter" style={{ '--v': Math.min(1, Math.max(0, source.relevance)) }} title={`Trained reranker score ${source.relevance.toFixed(3)} for this passage and question`}>
                    <i /><b>{source.relevance >= 0.9 ? 'Strong match' : source.relevance >= 0.6 ? 'Likely match' : 'Weak match'}</b>
                  </span>
                )}
              </span>
              <PiArrowRight aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {answer.trace && <RetrievalDetails trace={answer.trace} />}
    </div>
  )
}

function Tutor({ courseSlug, topics = [] }) {
  const base = `/courses/${encodeURIComponent(courseSlug)}`
  const [question, setQuestion] = useState('')
  const [thread, setThread] = useState([])
  const [conversationId, setConversationId] = useState(null)
  const [asking, setAsking] = useState('')
  const [error, setError] = useState(null)
  const [pending, setPending] = useState(false)
  const [citation, setCitation] = useState(null)
  const [version, setVersion] = useState(0)
  const history = useResource(`${base}/conversations?v=${version}`)

  function newChat() {
    setThread([])
    setConversationId(null)
    setError(null)
  }

  async function open(id) {
    setError(null)
    try {
      const { conversation } = await request(`${base}/conversations/${id}`)
      setThread(conversation.messages)
      setConversationId(conversation.id)
    } catch (failure) {
      setError(failure.message)
    }
  }

  async function remove(id) {
    try {
      await request(`${base}/conversations/${id}`, { method: 'DELETE' })
      if (id === conversationId) newChat()
      setVersion(value => value + 1)
    } catch (failure) {
      setError(failure.message)
    }
  }

  async function ask(event) {
    event.preventDefault()
    const value = question.trim()
    if (!value || pending) return

    setPending(true)
    setError(null)
    setAsking(value)
    try {
      const data = await request(`${base}/tutor`, {
        method: 'POST',
        body: conversationId ? { question: value, conversationId } : { question: value },
      })
      setThread(previous => [...previous, { question: value, answer: data }])
      setConversationId(data.conversationId)
      setVersion(previous => previous + 1)
      setQuestion('')
    } catch (failure) {
      setError(failure.message)
    } finally {
      setPending(false)
      setAsking('')
    }
  }

  const chats = history.data?.conversations ?? []

  return (
    <aside id="course-tutor" className="tutor-panel" aria-labelledby="tutor-title" tabIndex="-1">
      <div className="tutor-heading">
        <span className="tutor-symbol"><PiBookOpen aria-hidden="true" /></span>
        <div><h2 id="tutor-title">Course tutor</h2><p>Answers with links to the lesson.</p></div>
        {thread.length > 0 && <button type="button" className="text-button new-chat" onClick={newChat}>New chat</button>}
      </div>
      {chats.length > 0 && (
        <details className="tutor-history">
          <summary>Earlier chats ({chats.length})</summary>
          <ul>
            {chats.map(chat => (
              <li key={chat.id} aria-current={chat.id === conversationId ? 'true' : undefined}>
                <button type="button" className="text-button" onClick={() => open(chat.id)}>{chat.title}</button>
                <button type="button" className="icon-button" onClick={() => remove(chat.id)} aria-label={`Delete chat: ${chat.title}`}><PiTrash aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="tutor-body" aria-live="polite" aria-atomic="false" aria-busy={pending}>
        {thread.length === 0 && !asking && <p className="tutor-prompt">Ask a question about this course. Open any citation to read the original passage.</p>}
        {thread.length === 0 && !asking && topics.length > 0 && (
          <div className="tutor-starters">
            <span className="small-label">Try asking</span>
            {topics.slice(0, 3).map(title => {
              const text = `What are the main ideas in “${title}”?`
              return <button key={title} type="button" className="starter" onClick={() => { setQuestion(text); document.getElementById('question')?.focus() }}>{text}</button>
            })}
          </div>
        )}
        {thread.map((item, index) => <Exchange key={index} item={item} onCite={setCitation} />)}
        {asking && <p className="question">{asking}</p>}
        {pending && <div className="loading-state" role="status"><OrbLoader size={44} /><span>Looking through course material…</span></div>}
        {error && <p role="alert" className="form-error">{error}</p>}
      </div>
      <form onSubmit={ask} className="tutor-form">
        <label htmlFor="question">Ask a question</label>
        <div className="ask-field">
          <textarea id="question" rows="2" value={question} maxLength={1000} onChange={event => setQuestion(event.target.value)} placeholder="How does this concept work?" required />
          <button className="icon-button send-button" type="submit" disabled={pending || !question.trim()} aria-label="Ask course tutor"><PiPaperPlaneTilt aria-hidden="true" /></button>
        </div>
      </form>
      {citation && <EvidenceDialog courseSlug={courseSlug} citation={citation} onClose={() => setCitation(null)} />}
    </aside>
  )
}

export default Tutor
