import { randomInt } from 'node:crypto'

/** 發票隨機碼：4 位數字，用密碼學亂數（不可用 Math.random，會被猜） */
export function randomCode(): string {
  return String(randomInt(0, 10_000)).padStart(4, '0')
}

/** 台北時區的 YYYYMMDD 與 HH:mm:ss（發票日期時間一律台灣時間） */
export function taipeiDateTime(d: Date = new Date()): { date: string; time: string } {
  const p = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(d)
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? ''
  return {
    date: `${g('year')}${g('month')}${g('day')}`,
    time: `${g('hour')}:${g('minute')}:${g('second')}`,
  }
}
