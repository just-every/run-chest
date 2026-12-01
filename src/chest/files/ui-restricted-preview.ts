import { esc } from '../ui-shared'

export function restrictedPreviewPanel(d: any) {
 const current = d.versions.find((v: any) => v.id === d.item.current)
 if (!current) return ''
 const live = /\.docx$/i.test(current.filename)
 return `<section class="office-panel"${live ? ` data-office-item="${esc(d.id)}" data-office-version="${esc(current.id)}"` : ''}><h2 class="section-title">Preview</h2><iframe class="office-frame" title="File preview" sandbox="allow-scripts allow-same-origin" src="/api/chest/items/${esc(d.id)}/rendered-preview/${esc(current.id)}"></iframe>${live ? '<p class="quiet office-updates" role="status"></p>' : ''}</section>`
}
