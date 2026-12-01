import { extensionOf, extensions, kindOf, mediaTypes, type Extension } from './create-model'

export const downloadMediaTypes = { ...mediaTypes, pdf: 'application/pdf' }
type DownloadFormat = keyof typeof downloadMediaTypes
const legacy = { doc: 'docx', xls: 'xlsx', ppt: 'pptx' } as const

export function downloadFormats(filename: string): DownloadFormat[] {
 const suffix = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase()
 const extension: Extension | null = filename.includes('.') ? extensionOf(filename) ?? (Object.hasOwn(legacy, suffix) ? legacy[suffix as keyof typeof legacy] : null) : null
 if (!extension) return []
 const kind = kindOf(extension)
 return (['pdf', extensions.office[kind], extensions.odf[kind]] as const).filter(format => format !== suffix)
}
