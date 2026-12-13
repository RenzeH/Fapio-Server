/**
 * 字軌號碼狀態機（純函式，不碰資料庫）。
 * 狀態只能往前走：unused → allocated → issued → uploaded → voided。
 * 資料庫層（@fapio/db）用 unique index 與 SELECT ... FOR UPDATE SKIP LOCKED 保證原子性，
 * 這裡保證的是「不可跳步」。
 */
export type TrackNumberState = 'unused' | 'allocated' | 'issued' | 'uploaded' | 'voided'

const TRANSITIONS: Record<TrackNumberState, TrackNumberState[]> = {
  unused: ['allocated', 'voided'], // 期末未用字軌要作廢上傳
  allocated: ['issued', 'unused'], // 配號後未開立可釋放
  issued: ['uploaded'],
  uploaded: ['voided'],
  voided: [],
}

export function canTransition(from: TrackNumberState, to: TrackNumberState): boolean {
  return TRANSITIONS[from].includes(to)
}

export function transition(from: TrackNumberState, to: TrackNumberState): TrackNumberState {
  if (!canTransition(from, to)) {
    throw new Error(`字軌狀態不可由 ${from} 直接變成 ${to}`)
  }
  return to
}
