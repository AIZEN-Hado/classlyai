// The canvas scenes draw with the same tokens as the CSS, so both themes stay in step.
const channels = hex => {
  const value = hex.trim().replace('#', '')
  const full = value.length === 3 ? [...value].map(c => c + c).join('') : value
  return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16))
}

export function readPalette() {
  const style = getComputedStyle(document.documentElement)
  const token = (name, fallback) => channels(style.getPropertyValue(name) || fallback)
  return {
    dark: document.documentElement.dataset.theme !== 'light',
    g1: token('--g1', '#5eead4'),
    g2: token('--g2', '#8b7cff'),
    g3: token('--g3', '#ff7a6b'),
    coral: token('--coral', '#ff7a6b'),
    ink: token('--ink', '#eef2ff'),
    paper: token('--paper-50', '#0f1526'),
  }
}

export const mix = (a, b, t) => a.map((value, i) => Math.round(value + (b[i] - value) * t))
export const rgba = (rgb, alpha) => `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
