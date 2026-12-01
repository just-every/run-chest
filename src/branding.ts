import settings from './branding.json'
import { ink } from './base/theme-frame'

export const branding: { name: string; primaryColor: string; purpose?: string } = settings

const customTheme = '/chest-brand.css'
const color = branding.primaryColor
const hasCustomColor = /^#[a-f\d]{6}$/i.test(color) && (branding.name !== 'Chest' || color !== '#181818')
export const brandTheme = hasCustomColor ? customTheme : '/rer-theme.css'

export function brandStyles(request: Request): Response | null {
  if (!hasCustomColor || new URL(request.url).pathname !== customTheme) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
  const text = ink(color)
  const css = `@import url('/rer-theme.css');
:root {
  --rer-accent: ${color};
  --rer-accent-text: ${text};
  --rer-focus: ${color};
  --chest-action: ${color};
  --chest-action-text: ${text};
  --chest-action-hover: color-mix(in srgb, ${color} 92%, ${text === '#ffffff' ? 'black' : 'white'});
  --chest-action-soft: color-mix(in srgb, ${color} 10%, white);
  --chest-action-ink: color-mix(in srgb, ${color} 65%, black);
}`
  return new Response(request.method === 'HEAD' ? null : css, {
    headers: { 'content-type': 'text/css; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' },
  })
}
