import type { PrismaClient } from '@fapio/db'
import { type ProcessResultEntry, watchProcessResults } from '@fapio/turnkey'

/**
 * 把一個結果檔套用到發票與折讓。
 *
 * 每次啟動都會重讀目錄裡的舊檔（補停機期間漏掉的），所以同一個檔套用第二次必須沒有作用：
 * 以傳輸紀錄裡「這張單＋這個檔」有沒有出現過來判斷。
 */
export async function applyResults(
  prisma: PrismaClient,
  entries: ProcessResultEntry[],
  file: string,
) {
  // 同一張單在一個檔裡可能有好幾列（多個錯誤），所以只在第一次遇到時查有沒有處理過
  const doneBefore = new Map<string, boolean>()
  const alreadyApplied = async (target: { invoiceId: string } | { allowanceId: string }) => {
    const key = Object.values(target)[0] as string
    let done = doneBefore.get(key)
    if (done === undefined) {
      done =
        (await prisma.transportLog.findFirst({
          where: { ...target, kind: 'process-result', payload: file },
          select: { id: true },
        })) !== null
      doneBefore.set(key, done)
    }
    return done
  }

  for (const e of entries) {
    const number = e.allowanceNumber ?? e.invoiceNumber
    if (!number) continue
    const isVoidResult = e.cancel || /[FG]0501|Cancel/i.test(file)
    const log = {
      kind: 'process-result',
      ok: e.ok,
      message: e.ok ? '大平台已接收' : `大平台拒絕：${e.code ?? ''} ${e.description ?? ''}`,
      payload: file,
    }
    const result = e.ok
      ? { resultCode: e.code ?? '0', resultMessage: e.description ?? 'OK' }
      : { resultCode: e.code ?? null, resultMessage: e.description ?? null }
    const data = isVoidResult
      ? { status: e.ok ? ('voided' as const) : ('failed' as const), ...result }
      : e.ok
        ? { status: 'uploaded' as const, uploadedAt: new Date(), ...result }
        : { status: 'failed' as const, ...result }
    // 開立的結果可能比作廢晚到：按過作廢的單，狀態只聽作廢的結果
    const guard = isVoidResult ? {} : { voidedAt: null }

    // 字軌號碼是 2 英文 8 數字，折讓單號是純數字
    if (/^[A-Z]{2}\d{8}$/.test(number)) {
      const inv = await prisma.invoice.findUnique({ where: { number } })
      if (!inv || (await alreadyApplied({ invoiceId: inv.id }))) continue
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.invoice.updateMany({ where: { id: inv.id, ...guard }, data })
        if (count === 0 && e.ok)
          await tx.invoice.update({ where: { id: inv.id }, data: { uploadedAt: new Date() } })
        if (count > 0 && e.ok && !isVoidResult)
          await tx.trackNumber.update({
            where: { id: inv.trackNumberId },
            data: { state: 'uploaded' },
          })
        await tx.transportLog.create({ data: { invoiceId: inv.id, ...log } })
      })
    } else {
      const a = await prisma.allowance.findUnique({ where: { number } })
      if (!a || (await alreadyApplied({ allowanceId: a.id }))) continue
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.allowance.updateMany({ where: { id: a.id, ...guard }, data })
        if (count === 0 && e.ok)
          await tx.allowance.update({ where: { id: a.id }, data: { uploadedAt: new Date() } })
        await tx.transportLog.create({ data: { allowanceId: a.id, ...log } })
      })
    }
  }
}

/** 監看 Turnkey 的 ProcessResult，把大平台結果寫回發票與折讓的狀態 */
export function startResultSync(prisma: PrismaClient, dir: string) {
  return watchProcessResults({
    processResultDir: dir,
    onResult: (entries, file) => applyResults(prisma, entries, file),
    onError: (err, file) => console.error('[result-sync]', file, err),
  })
}
