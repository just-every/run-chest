import settings from './branding.json'
import { ink } from './base/theme-frame'

export const branding: { name: string; primaryColor: string; purpose?: string } = settings

const customTheme = '/chest-brand.css'
const color = branding.primaryColor.toLowerCase()
const hasCustomColor = /^#[a-f\d]{6}$/i.test(color) && (branding.name !== 'Chest' || color !== '#181818')
export const brandTheme = hasCustomColor ? customTheme : '/rer-theme.css'

export function brandStyles(request: Request): Response | null {
  if (!hasCustomColor || new URL(request.url).pathname !== customTheme) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
  const text = ink(color)
  const darkAccent = `color-mix(in srgb, ${color} 40%, black)`
  // Native sign-in appends fonts.css after the theme. Override its root defaults.
  const css = `@import url('/rer-theme.css');
html:root {
  --rer-accent: ${color};
  --rer-accent-text: ${text};
  --rer-focus: ${darkAccent};
  --chest-action: ${color};
  --chest-action-text: ${text};
  --chest-action-hover: color-mix(in srgb, ${color} 92%, ${text === '#ffffff' ? 'black' : 'white'});
  --chest-action-soft: color-mix(in srgb, ${color} 10%, white);
  --chest-action-ink: ${darkAccent};
  --chest-focus-ring: 0 0 0 3px color-mix(in srgb, ${color} 35%, transparent);
}`
  return new Response(request.method === 'HEAD' ? null : css, {
    headers: { 'content-type': 'text/css; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' },
  })
}
