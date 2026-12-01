import branding from '../branding.json'
import { ink } from '../base/theme-frame'

export const brandName = branding.name

// Chest's shipped color predates its theme. Keep the stock palette until setup
// supplies a different color, then use it in Base frames and Chest controls.
const stockColor = '#181818'
const color = branding.primaryColor.toLowerCase()
const customized = /^#[\da-f]{6}$/.test(color) && color !== stockColor
const stylesheet = '/chest-brand.css'
export const brandTheme = customized ? stylesheet : '/rer-theme.css'

export function brandStyles(request: Request): Response | null {
  const { method } = request
  if (!customized || (method !== 'GET' && method !== 'HEAD') || new URL(request.url).pathname !== stylesheet) return null
  const text = ink(color)
  const hover = text === '#ffffff' ? 'black' : 'white'
  const css = `@import url("/rer-theme.css");
:root:root {
  --rer-accent: ${color};
  --rer-accent-text: ${text};
  --rer-focus: ${color};
  --chest-action: ${color};
  --chest-action-text: ${text};
  --chest-action-hover: color-mix(in srgb, ${color} 88%, ${hover});
  --chest-action-soft: color-mix(in srgb, ${color} 12%, white);
  --chest-action-ink: color-mix(in srgb, ${color} 65%, black);
  --chest-focus-ring: 0 0 0 3px color-mix(in srgb, ${color} 35%, transparent);
}`
  return new Response(method === 'HEAD' ? null : css, {
    headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' },
  })
}
