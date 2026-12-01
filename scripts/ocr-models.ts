import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Plugin } from 'vite'

const require = createRequire(import.meta.url)

// Serve the locked models as installation assets so they do not count towards
// the hosted Worker's code size. Vite's dev server serves the same bytes.
export function ocrModels(): Plugin {
 const models = ['eng', 'spa'].map(language => {
  const name = `${language}.traineddata.gz`
  const directory = dirname(require.resolve(`@tesseract.js-data/${language}`))
  return { name: `chest-ocr/${name}`, path: join(directory, '4.0.0_best_int', name) }
 })
 return {
  name: 'chest-ocr-models',
  configureServer(server) {
   for (const model of models) server.middlewares.use(`/${model.name}`, (_request, response, next) => {
    void readFile(model.path).then(bytes => {
     response.setHeader('content-type', 'application/octet-stream')
     response.end(bytes)
    }, next)
   })
  },
  async generateBundle() {
   if (this.environment.name !== 'client') return
   for (const model of models) this.emitFile({ type: 'asset', fileName: model.name, source: await readFile(model.path) })
  },
 }
}
