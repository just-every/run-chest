import { esc } from '../ui-shared'
import type { FileVersion } from './model'

export function emailPreviewUrl(item: string, v: FileVersion & { sourceItem?: string }) {
 return /\.(?:eml|msg)$/i.test(v.filename)
  ? `/api/chest/items/${esc(v.sourceItem || item)}/email-preview/${esc(v.id)}` : ''
}
