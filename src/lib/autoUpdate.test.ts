import { describe, expect, it } from 'vitest'
import { canReload, IDLE, type Snapshot } from './autoUpdate'

const free: Snapshot = { idle: IDLE, busy: false, touched: false, typed: false, online: true, sync: { status: 'al-dia', pending: 0 }, sinceLast: Infinity }
const at = (x: Partial<Snapshot>) => canReload({ ...free, ...x })

describe('actualizarse sola', () => {
  it('se recarga cuando nadie la usa', () => {
    expect(at({})).toBe(true)
    expect(at({ sync: { status: 'apagado', pending: 0 } })).toBe(true)
    expect(at({ typed: true })).toBe(true) // una búsqueda escrita se conserva
  })
  it('espera si alguien la está usando o hay algo a medias', () => {
    expect(at({ idle: IDLE - 1 })).toBe(false)
    expect(at({ busy: true, idle: 10 * IDLE })).toBe(false)
    expect(at({ touched: true })).toBe(false)
    expect(at({ touched: true, typed: true, idle: 1e9 })).toBe(false)
    expect(at({ touched: true, idle: 31 * 60_000 })).toBe(true)
  })
  it('espera si falta enviar algo o no hay internet', () => {
    expect(at({ online: false })).toBe(false)
    expect(at({ sync: { status: 'al-dia', pending: 1 } })).toBe(false)
    expect(at({ sync: { status: 'sincronizando', pending: 0 } })).toBe(false)
    expect(at({ sync: { status: 'sin-internet', pending: 0 } })).toBe(false)
  })
  it('un error al enviar no impide recibir la versión que lo corrige', () => {
    expect(at({ sync: { status: 'error', pending: 3 } })).toBe(true)
  })
  it('no se recarga dos veces seguidas', () => {
    expect(at({ sinceLast: 60_000 })).toBe(false)
  })
})
