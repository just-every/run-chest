declare module 'tesseract.js-core/tesseract-core-lstm.js' {
 type Reader = {
  Init(path: string, languages: string, mode: number): number
  SetImageFile(orientation: number, angle: number): number
  GetUTF8Text(): string
  MeanTextConf(): number
 }
 export default function createTesseract(options: {
  instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void): WebAssembly.Exports
  print(): void
  printErr(): void
 }): Promise<{
  FS: { writeFile(path: string, data: Uint8Array): void }
  TessBaseAPI: new () => Reader
  OEM_LSTM_ONLY: number
  destroy(reader: Reader): void
 }>
}

declare module '*.traineddata.gz?url&inline' {
 const data: string
 export default data
}
