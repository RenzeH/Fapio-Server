import { readFile } from 'node:fs/promises'
import { watch } from 'chokidar'
import { type ProcessResultEntry, parseProcessResult } from './process-result.js'

export interface WatchOptions {
  /** Turnkey 的 Unpack/BAK/ProcessResult 目錄 */
  processResultDir: string
  onResult: (entries: ProcessResultEntry[], file: string) => Promise<void> | void
  onError?: (err: unknown, file?: string) => void
}

/**
 * 監看 ProcessResult 目錄；新檔出現（寫完後）就解析回呼。回傳關閉函式。
 * 啟動時目錄裡已有的檔也會回呼一次，這樣停機期間送到的結果才不會漏掉；
 * 所以 onResult 必須能接受同一個檔重複送來。一次只處理一個，舊檔多時才不會同時打爆資料庫。
 */
export function watchProcessResults(opts: WatchOptions): () => Promise<void> {
  const w = watch(opts.processResultDir, {
    ignoreInitial: false,
    awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 300 },
    depth: 3,
  })
  let queue = Promise.resolve()
  const handle = async (file: string) => {
    try {
      const xml = await readFile(file, 'utf8')
      await opts.onResult(parseProcessResult(xml), file)
    } catch (err) {
      opts.onError?.(err, file)
    }
  }
  w.on('add', (file) => {
    queue = queue.then(() => handle(file))
  })
  w.on('error', (err) => opts.onError?.(err))
  return () => w.close()
}
