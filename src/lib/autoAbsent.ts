import type { ComedorDB, DayMark, ISODate } from '../db/schema'
import { lastSeq, onSyncState } from './cloud'
import { addDays, inRange } from './dates'

/** Quién puso la marca, cuando la puso la app sola al terminar el día. */
export const AUTO = 'automatico'
export const isAuto = (m?: Pick<DayMark, 'createdBy'>) => m?.createdBy === AUTO
/** Jeremy lo pidió el 28/12/2026: los días anteriores no se tocan. */
export const AUTO_ABSENT_FROM: ISODate = '2026-12-28'
/** Solo se repasan las últimas dos semanas, para no cargar el celular. */
const LOOK_BACK = 14

const limaDay = (d = new Date()): ISODate => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(d)
const isCampanista = (group: string) => /campa(ñ|n)/i.test(group.normalize('NFC'))

/**
 * Al terminar el día (medianoche de Lima), el campañista sin ninguna comida ni marca queda como "No asistió".
 *
 * - Si en su sector nadie anotó comidas ese día, no se marca a nadie: el comedor todavía no lo registró.
 * - Si después llega una comida (p. ej. de un equipo que estuvo sin internet), la marca automática se quita.
 * - Varios equipos pueden hacerlo a la vez: la marca tiene el mismo id en todos, así que no se repite.
 *   Lleva la hora de inicio del día para que una marca puesta a mano siempre le gane (ver putUnique en cloud.ts).
 */
export async function markAbsentCampanistas(db: ComedorDB, today: ISODate = limaDay()): Promise<{ added: number; removed: number }> {
  const to = addDays(today, -1)
  const back = addDays(today, -LOOK_BACK)
  const from = back > AUTO_ABSENT_FROM ? back : AUTO_ABSENT_FROM
  if (to < from) return { added: 0, removed: 0 }
  return db.transaction('rw', [db.groups, db.workers, db.assignments, db.servicePeriods, db.consumptions, db.marks], async () => {
    const groups = new Set((await db.groups.toArray()).filter((g) => isCampanista(g.name)).map((g) => g.id))
    const cons = (await db.consumptions.where('date').between(from, to, true, true).toArray()).filter((c) => c.status === 'vigente')
    const ate = new Set(cons.map((c) => `${c.workerId}|${c.date}`))
    const registered = new Set(cons.map((c) => `${c.companyId}|${c.date}`))
    const marks = await db.marks.where('date').between(from, to, true, true).toArray()
    const marked = new Set(marks.map((m) => `${m.workerId}|${m.date}`))

    const wrong = marks.filter((m) => isAuto(m) && ate.has(`${m.workerId}|${m.date}`)).map((m) => m.id)
    await db.marks.bulkDelete(wrong)

    const people = (await db.assignments.toArray()).filter((a) => groups.has(a.groupId))
    const ids = [...new Set(people.map((a) => a.workerId))]
    const real = new Set((await db.workers.bulkGet(ids)).flatMap((w) => (w && w.kind !== 'extras' ? [w.id] : [])))
    const periods = await db.servicePeriods.where('workerId').anyOf(ids).toArray()
    const fresh = new Map<string, DayMark>()
    for (let date = from; date <= to; date = addDays(date, 1)) {
      for (const a of people) {
        const key = `${a.workerId}|${date}`
        if (!real.has(a.workerId) || !inRange(date, a.from, a.to) || !registered.has(`${a.companyId}|${date}`) || ate.has(key) || marked.has(key)) continue
        if (!periods.some((p) => p.workerId === a.workerId && inRange(date, p.start, p.end))) continue
        fresh.set(key, { id: `auto-${date}-${a.workerId}`, workerId: a.workerId, date, code: 'X', createdBy: AUTO, createdAt: `${date}T00:00:00.000Z` })
      }
    }
    await db.marks.bulkAdd([...fresh.values()])
    return { added: fresh.size, removed: wrong.length }
  })
}

/**
 * Lo hace cualquier equipo con la app abierta, y solo después de recibir lo de los demás:
 * un equipo sin internet no sabe qué marcaron los otros. Si a medianoche no hay ninguno, lo hace el primero que abra.
 */
export function startAutoAbsent(db: ComedorDB) {
  let last = ''
  let running = false
  return onSyncState((s) => {
    if (s.status !== 'al-dia' || running) return
    // solo si empezó otro día o cambió algo en la base: así no se repasa todo cada minuto
    const key = `${limaDay()}|${lastSeq()}`
    if (key === last) return
    running = true
    markAbsentCampanistas(db)
      .then(() => { last = key })
      .catch((e) => console.error('No se pudo marcar la inasistencia automática', e))
      .finally(() => { running = false })
  })
}
