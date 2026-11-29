import { useState } from 'react'
import { PiArrowUpRight, PiBookOpen, PiMoon, PiSun } from 'react-icons/pi'
import { Link } from 'react-router-dom'
import OrbLoader from './OrbLoader.jsx'

export function Brand({ linked = false }) {
  const inner = <><span className="brand-mark"><PiBookOpen aria-hidden="true" /></span><span>Classly<span className="brand-accent">AI</span></span></>
  return linked ? <Link className="brand" to="/">{inner}</Link> : <div className="brand">{inner}</div>
}

export function ResourceFeedback({ resource, label, orbSize = 56 }) {
  if (resource.loading) return <div className="loading-state" role="status"><OrbLoader size={orbSize} /><span>{label}</span></div>
  if (!resource.error) return null
  return (
    <div className="inline-feedback">
      <p role="alert">{resource.error.message}</p>
      <button className="text-button" onClick={resource.retry} type="button">Try again <PiArrowUpRight aria-hidden="true" /></button>
    </div>
  )
}

// The theme lives on <html data-theme>. A choice is remembered; without one the system setting decides (see index.html).
export function ThemeToggle({ className = '' }) {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'dark')
  const next = theme === 'dark' ? 'light' : 'dark'

  function toggle() {
    const apply = () => {
      document.documentElement.dataset.theme = next
      setTheme(next)
      window.dispatchEvent(new Event('themechange'))
    }
    try { localStorage.setItem('classlyai-theme', next) } catch { /* private window: the choice lasts for this visit only */ }
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(apply)
    else apply()
  }

  return (
    <button type="button" className={`theme-toggle ${className}`} onClick={toggle} aria-label={`Switch to the ${next} theme`} title={`Switch to the ${next} theme`}>
      <PiMoon className="moon" aria-hidden="true" /><PiSun className="sun" aria-hidden="true" />
    </button>
  )
}
