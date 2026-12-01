import { gunzipSync } from 'fflate'
import { franc } from 'franc-min'
import createTesseract from 'tesseract.js-core/tesseract-core-lstm.js'
import wasm from 'tesseract.js-core/tesseract-core-lstm.wasm'
import type { Bindings } from '../../auth.server'
import type { PageImage } from './raster'

export const OCR_PARSER = 'tesseract.js-core@6.1.2'

export async function recognize(env: Bindings, image: PageImage) {
 // Use the Worker's compiled module and bundled language data. The engine gets a
 // fresh instance per page, and its virtual filesystem holds only this page.
 // The Emscripten glue expects __dirname under nodejs_compat.
 ;(globalThis as { __dirname?: string }).__dirname ??= '/'
 const core = await createTesseract({
  instantiateWasm(imports, done) {
   const instance = new WebAssembly.Instance(wasm, imports)
   done(instance, wasm)
   return instance.exports
  },
  print() {},
  printErr() {},
 })
 for (const language of ['eng', 'spa']) {
  const url = new URL(`/chest-ocr/${language}.traineddata.gz`, env.RER_DEV_ORIGIN ?? env.AUTH_ORIGIN)
  const response = await env.ASSETS?.fetch(new Request(url))
  if (!response?.ok) throw new Error('A bundled OCR language model could not be loaded.')
  core.FS.writeFile(`/${language}.traineddata`, gunzipSync(new Uint8Array(await response.arrayBuffer())))
 }
 core.FS.writeFile('/input', image.bytes)
 const reader = new core.TessBaseAPI()
 try {
  if (reader.Init('/', 'eng+spa', core.OEM_LSTM_ONLY) !== 0) throw new Error('Local OCR could not start.')
  if (reader.SetImageFile(1, 0) !== 0) throw new Error('Local OCR could not open the page image.')
  const text = reader.GetUTF8Text().trim().normalize('NFC')
  const detected = franc(text, { only: ['eng', 'spa'] })
  return { text, language: detected === 'eng' ? 'en' : detected === 'spa' ? 'es' : 'und', confidence: reader.MeanTextConf() / 100 }
 } finally { core.destroy(reader) }
}
