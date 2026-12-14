/**
 * Turnkey 把每一張單的處理結果記在自己的資料庫（turnkey_message_log）。
 *
 * 不讀 ProcessResult 檔：平台收下時，檔案裡只有一個代碼 00000，沒有發票號碼，
 * 要靠 Turnkey 自己的紀錄才知道是哪幾張。而且格式不對、憑證過期這類在自己這一端
 * 就失敗的，根本不會有結果檔，只會出現在這張表。
 */
export const MESSAGE_LOG_SQL = `
  SELECT l.seqno, l.subseqno, l.message_type, l.status, l.invoice_identifier, l.message_dts,
         e.errorcode, e.message
  FROM turnkey_message_log l
  LEFT JOIN LATERAL (
    SELECT s.errorcode,
           concat(s.message1, s.message2, s.message3, s.message4, s.message5, s.message6) AS message
    FROM turnkey_sysevent_log s
    WHERE s.seqno = l.seqno AND s.subseqno = l.subseqno
    ORDER BY s.eventdts DESC LIMIT 1
  ) e ON l.status = 'E'
  WHERE l.in_out_bound = 'O' AND l.status IN ('C', 'E')
    AND l.message_type IN ('F0401', 'F0501', 'G0401', 'G0501')
    AND l.message_dts >= $1
    AND (l.message_dts, l.seqno, l.subseqno) > ($2, $3, $4)
  ORDER BY l.message_dts, l.seqno, l.subseqno
  LIMIT $5`

export interface MessageLogRow {
  seqno: string
  subseqno: string
  message_type: string
  /** C 平台已收下、E 失敗（P 處理中、G 已產生，這兩種不讀） */
  status: string
  invoice_identifier: string | null
  message_dts: string
  errorcode?: string | null
  message?: string | null
}

export interface MessageResult {
  /** 這一筆紀錄的身分；同一筆重讀時用來判斷做過沒有 */
  key: string
  /** 發票號碼或折讓單號 */
  number: string
  kind: 'invoice' | 'allowance'
  /** 這是作廢訊息的結果 */
  cancel: boolean
  ok: boolean
  code?: string
  description?: string
}

/** 識別碼的格式是「訊息代號 5 碼＋單號＋日期 8 碼」。認不出來回 null */
export function readMessageLog(row: MessageLogRow): MessageResult | null {
  const m = /^([FG])(0401|0501)(.+)\d{8}$/.exec(row.invoice_identifier ?? '')
  if (!m?.[3] || (row.status !== 'C' && row.status !== 'E')) return null
  const ok = row.status === 'C'
  // 平台退件時，訊息開頭是「[代碼] 說明|參數」
  const reason = /^\[([^\]]+)\]\s*(.*)$/s.exec(row.message ?? '')
  return {
    key: `turnkey:${row.message_dts}:${row.seqno}-${row.subseqno}:${row.status}`,
    number: m[3],
    kind: m[1] === 'F' ? 'invoice' : 'allowance',
    cancel: m[2] === '0501',
    ok,
    ...(ok
      ? {}
      : {
          code: reason?.[1] ?? row.errorcode ?? undefined,
          description: (reason?.[2] ?? row.message ?? '').replace(/[|\s]+$/, '') || undefined,
        }),
  }
}
