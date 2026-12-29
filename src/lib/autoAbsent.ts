import type { DayMark } from '../db/schema'

/**
 * El 28/12/2026 la app ponía sola "No asistió" al campañista sin comidas; Jeremy pidió quitarlo el 29/12/2026.
 * Las marcas que alcanzó a poner se conservan y se distinguen de las puestas a mano.
 */
export const isAuto = (m?: Pick<DayMark, 'createdBy'>) => m?.createdBy === 'automatico'
