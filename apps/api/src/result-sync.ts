import type { PrismaClient } from '@fapio/db'
import { watchProcessResults } from '@fapio/turnkey'

/** 監看 Turnkey 的 ProcessResult，把大平台結果寫回發票狀態 */
export function startResultSync(prisma: PrismaClient, dir: string) {
  return watchProcessResults({
    processResultDir: dir,
    onResult: async (entries, file) => {
      for (const e of entries) {
        if (!e.invoiceNumber) continue
        const inv = await prisma.invoice.findUnique({ where: { number: e.invoiceNumber } })
        if (!inv) continue
        const isVoidResult = /F0501|Cancel/i.test(file)
        await prisma.invoice.update({
          where: { id: inv.id },
          data: e.ok
            ? {
                status: isVoidResult ? 'voided' : 'uploaded',
                uploadedAt: new Date(),
                resultCode: e.code ?? '0',
                resultMessage: e.description ?? 'OK',
              }
            : {
                status: 'failed',
                resultCode: e.code ?? null,
                resultMessage: e.description ?? null,
              },
        })
        if (e.ok && !isVoidResult)
          await prisma.trackNumber.update({
            where: { id: inv.trackNumberId },
            data: { state: 'uploaded' },
          })
        await prisma.transportLog.create({
          data: {
            invoiceId: inv.id,
            kind: 'process-result',
            ok: e.ok,
            message: e.ok ? '大平台已接收' : `大平台拒絕：${e.code ?? ''} ${e.description ?? ''}`,
            payload: file,
          },
        })
      }
    },
    onError: (err, file) => console.error('[result-sync]', file, err),
  })
}
