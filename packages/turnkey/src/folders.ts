import { join } from 'node:path'

/**
 * Turnkey 3.2 的工作目錄是固定的，它只讀這些位置，放錯地方不會有任何錯誤訊息，檔案就一直躺在那裡。
 * 2026-12-14 用 3.2.2 實際跑過上傳轉檔確認；改版時要重新確認。
 */
export type UploadType = 'F0401' | 'F0501' | 'F0701' | 'G0401' | 'G0501' | 'E0402'
export type DownloadType = 'E0501' | 'E0502' | 'E0503' | 'E0504'

export const UPLOAD_TYPES: UploadType[] = ['F0401', 'F0501', 'F0701', 'G0401', 'G0501', 'E0402']
export const DOWNLOAD_TYPES: DownloadType[] = ['E0501', 'E0502', 'E0503', 'E0504']

/** 要上傳的 XML 放這裡。發票與折讓不分公司或消費者，都是 B2S 存證；空白字軌是給平台的訊息 */
export const uploadDir = (workDir: string, type: UploadType) =>
  join(workDir, 'UpCast', type === 'E0402' ? 'B2PMESSAGE' : 'B2SSTORAGE', type, 'SRC')

/** 平台送來、Turnkey 解開之後的檔。底下還有「日期／小時」兩層 */
export const downloadDir = (workDir: string, type: DownloadType) =>
  join(workDir, 'Unpack', 'BAK', type)
