import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import Classroom from './Classroom.jsx'
import '@fontsource-variable/fraunces/full.css'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './classroom.css'
import './editorial.css'
import './aurora.css'

// Cursor spotlight: rows and cards read the pointer position relative to themselves.
document.addEventListener('pointermove', event => {
  const target = event.target instanceof Element ? event.target.closest('.course-card, .lesson-row, .review-card, .starter') : null
  if (!target) return
  const box = target.getBoundingClientRect()
  target.style.setProperty('--mx', `${event.clientX - box.left}px`)
  target.style.setProperty('--my', `${event.clientY - box.top}px`)
}, { passive: true })

// Depth: course cards tilt toward the pointer, a few degrees at most.
const tiltable = matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)')
let tilted = null
function untilt() {
  if (!tilted) return
  tilted.style.removeProperty('--rx')
  tilted.style.removeProperty('--ry')
  tilted = null
}
document.addEventListener('pointermove', event => {
  if (!tiltable.matches) return
  const card = event.target instanceof Element ? event.target.closest('.course-card:not(.resume-lesson)') : null
  if (card !== tilted) untilt()
  if (!card) return
  const box = card.getBoundingClientRect()
  const x = (event.clientX - box.left) / box.width - 0.5
  const y = (event.clientY - box.top) / box.height - 0.5
  tilted = card
  card.style.setProperty('--rx', `${(x * 7).toFixed(2)}deg`)
  card.style.setProperty('--ry', `${(-y * 7).toFixed(2)}deg`)
}, { passive: true })
document.addEventListener('pointerleave', untilt)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <Classroom />
    </BrowserRouter>
  </StrictMode>,
)
