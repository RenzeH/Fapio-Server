import { readFile } from 'node:fs/promises'
import { watch } from 'chokidar'
import { type ProcessResultEntry, parseProcessResult } from './process-result.js'

export interface WatchOptions {
  /** Turnkey 的 Unpack/BAK/ProcessResult 目錄 */
  processResultDir: string
  onResult: (entries: ProcessResultEntry[], file: string) => Promise<void> | void
  onError?: (err: unknown, file?: string) => void
}

/** 監看 ProcessResult 目錄；新檔出現（寫完後）就解析回呼。回傳關閉函式。 */
export function watchProcessResults(opts: WatchOptions): () => Promise<void> {
  const w = watch(opts.processResultDir, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 300 },
    depth: 3,
  })
  w.on('add', async (file) => {
    try {
      const xml = await readFile(file, 'utf8')
      await opts.onResult(parseProcessResult(xml), file)
    } catch (err) {
      opts.onError?.(err, file)
    }
  })
  w.on('error', (err) => opts.onError?.(err))
  return () => w.close()
}
