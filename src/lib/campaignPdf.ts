import { jsPDF } from 'jspdf'
import autoTable, { type CellDef, type RowInput, type UserOptions } from 'jspdf-autotable'
import type { PayerType } from '../db/schema'
import type { CampaignReport, ReportGroup } from './campaignReport'
import { dow, formatDate, formatDateTime } from './dates'
import { MARK_CODES } from './engine'
import { money } from './money'

type RGB = [number, number, number]
const NAVY: RGB = [15, 42, 74]
const INK: RGB = [24, 34, 48]
const MUTED: RGB = [100, 112, 128]
const LINE: RGB = [205, 212, 221]
const SOFT: RGB = [241, 244, 248]
const OK: RGB = [21, 128, 61]
const OK_BG: RGB = [226, 243, 232]
const BLUE: RGB = [29, 78, 216]
const BLUE_BG: RGB = [227, 235, 253]
const WARN: RGB = [160, 80, 6]
const WARN_BG: RGB = [253, 240, 220]
const BAD: RGB = [185, 28, 28]

const PAYER_TEXT: Record<PayerType, string> = { empresa: 'Paga Minera Fortuna', grupo: 'Paga su contrata', trabajador: 'Cada uno paga lo suyo' }
const payerText = (g: ReportGroup) => (g.payers.length === 1 ? PAYER_TEXT[g.payers[0]] : g.payers.length ? 'Pago mixto' : '')
const num = (n: number) => n.toLocaleString('es-PE')
const ate = (g: ReportGroup) => g.rows.filter((x) => x.qty > 0).length
const count = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`
const PLURAL: Record<string, string> = { Desayuno: 'Desayunos', Almuerzo: 'Almuerzos', Cena: 'Cenas' }
const SHORT: Record<string, string> = { Desayuno: 'Des.', Almuerzo: 'Alm.', Cena: 'Cena' }
const amount = (c: number) => money(c).replace(/^(-?)S\/\s*/, '$1')

const M = 10 // margen de la hoja, en mm
const TOP = 20 // debajo de la cabecera que se repite
/** Con más días que esto las casillas ya no se leen: el PDF lleva solo los totales. */
const MAX_DAY_COLUMNS = 31

export const campaignPdfName = (r: Pick<CampaignReport, 'sector' | 'from' | 'to'>) =>
  `reporte-${r.sector.replace(/^Minera\s+/i, '').toLowerCase().replace(/\s+/g, '-')}-${r.from}-al-${r.to}.pdf`

/** Arma el PDF: primero el resumen de todos los grupos y después el cuadro de cada grupo con su gente. */
export function campaignPdf(r: CampaignReport, now = new Date()): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const sector = r.sector.replace(/^Minera\s+/i, '')
  const range = `Del ${formatDate(r.from)} al ${formatDate(r.to)}`
  doc.setProperties({ title: `Comedor Fortuna · ${sector} · ${range}` })

  const text = (s: string, x: number, y: number, o: { size?: number; bold?: boolean; color?: RGB; align?: 'left' | 'right' | 'center' } = {}) => {
    doc.setFont('helvetica', o.bold ? 'bold' : 'normal').setFontSize(o.size ?? 9).setTextColor(...(o.color ?? INK))
    doc.text(s, x, y, { align: o.align ?? 'left' })
  }
  const endY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
  const base: UserOptions = {
    theme: 'grid',
    margin: { left: M, right: M, top: TOP, bottom: 14 },
    styles: { font: 'helvetica', fontSize: 8, textColor: INK, lineColor: LINE, lineWidth: 0.15, cellPadding: { top: 1.1, bottom: 1.1, left: 1.2, right: 1.2 }, valign: 'middle' },
    headStyles: { fillColor: SOFT, textColor: INK, fontStyle: 'bold', halign: 'center' },
    footStyles: { fillColor: SOFT, textColor: INK, fontStyle: 'bold' },
    rowPageBreak: 'avoid',
    showFoot: 'lastPage',
  }

  /* ---- Resumen */
  doc.setFillColor(...NAVY).rect(0, 0, W, 27, 'F')
  text('Reporte de la campaña', M, 12, { size: 17, bold: true, color: [255, 255, 255] })
  text(`Comedor Fortuna · ${sector}`, M, 20, { size: 11, color: [255, 255, 255] })
  text(range, W - M, 12, { size: 13, bold: true, color: [255, 255, 255], align: 'right' })
  text(`Hecho el ${formatDateTime(now.toISOString())}`, W - M, 20, { size: 9, color: [255, 255, 255], align: 'right' })

  const boxes: [string, string, RGB?][] = [
    ['Personas que comieron', num(r.people)],
    ...r.meals.map((m, i): [string, string] => [PLURAL[m.name] ?? m.name, num(r.byMeal[i])]),
    ...(r.extrasQty ? [['Platos extras', num(r.extrasQty)] as [string, string]] : []),
    ['Total de la campaña', money(r.total)],
    ['Ya cobrado', money(r.paid), OK],
    ['Falta cobrar', money(r.due - r.paid), r.due > r.paid ? BAD : OK],
  ]
  const bw = (W - 2 * M - (boxes.length - 1) * 3) / boxes.length
  boxes.forEach(([label, value, color], i) => {
    const x = M + i * (bw + 3)
    doc.setDrawColor(...LINE).setFillColor(...SOFT).roundedRect(x, 32, bw, 16, 1.5, 1.5, 'FD')
    text(label, x + 2.5, 37.5, { size: 7.5, color: MUTED })
    text(value, x + 2.5, 44.5, { size: 11.5, bold: true, color })
  })

  text('Resumen por grupo', M, 57, { size: 12, bold: true })
  const right = { halign: 'right' as const }
  autoTable(doc, {
    ...base,
    startY: 60,
    styles: { ...base.styles, fontSize: 9 },
    head: [['Grupo', 'Quién paga', 'Comieron', ...r.meals.map((m) => PLURAL[m.name] ?? m.name), ...(r.extrasQty ? ['Extras'] : []), 'Total S/', 'Pagado S/', 'Falta S/']],
    body: r.groups.map((g): RowInput => [
      { content: g.name, styles: { fontStyle: 'bold' } },
      payerText(g),
      { content: ate(g) || '', styles: right },
      ...g.byMeal.map((n): CellDef => ({ content: n ? num(n) : '', styles: right })),
      ...(r.extrasQty ? [{ content: g.extras.reduce((s, x) => s + x.qty, 0) || '', styles: right }] : []),
      { content: amount(g.total), styles: right },
      { content: amount(g.paid), styles: right },
      { content: amount(g.due - g.paid), styles: { ...right, textColor: g.due > g.paid ? BAD : OK } },
    ]),
    foot: [[
      { content: 'Total', colSpan: 2 },
      { content: r.groups.reduce((s, g) => s + ate(g), 0), styles: right },
      ...r.byMeal.map((n): CellDef => ({ content: num(n), styles: right })),
      ...(r.extrasQty ? [{ content: r.extrasQty, styles: right }] : []),
      { content: amount(r.total), styles: right },
      { content: amount(r.paid), styles: right },
      { content: amount(r.due - r.paid), styles: right },
    ]],
  })
  let y = endY() + 6
  const note = (s: string, size = 8) => {
    doc.setFont('helvetica', 'normal').setFontSize(size)
    const lines: string[] = doc.splitTextToSize(s, W - 2 * M)
    for (const line of lines) {
      if (y > H - 15) { doc.addPage(); y = TOP + 3 }
      text(line, M, y, { size, color: MUTED })
      y += size * 0.45
    }
    y += 1.5
  }
  const codes = [...new Set(r.groups.flatMap((g) => g.rows.flatMap((x) => x.cells.filter((c) => !c.qty && c.mark).map((c) => c.mark!))))].sort()
  const withDays = r.days.length <= MAX_DAY_COLUMNS
  if (!r.groups.length) note('No hay comidas anotadas en esta campaña.', 10)
  else if (withDays) {
    note(`Cómo leer los cuadros: el número es cuántas comidas tuvo la persona ese día (3 = desayuno, almuerzo y cena).${codes.length ? ` Marcas: ${codes.map((c) => (MARK_CODES[c] && MARK_CODES[c] !== c ? `${c} = ${MARK_CODES[c].toLowerCase()}` : c)).join(', ')}.` : ''} Casilla vacía: sin comida anotada.`)
  } else note('El periodo tiene más de 31 días, por eso los cuadros llevan los totales de cada persona y no el detalle por día.')
  if (r.emptyGroups.length) note(`Grupos sin comidas en esta campaña: ${r.emptyGroups.join(', ')}.`)

  /* ---- Un cuadro por grupo */
  doc.addPage()
  y = TOP
  for (const g of r.groups) {
    // el grupo empieza en hoja nueva si no entra completo en lo que queda, salvo que de todos modos ocupe más de una
    const height = 26 + (g.rows.length + (g.extras.length ? g.extras.length + 2 : 0)) * 5.6
    if (y > TOP && y + Math.min(height, 90) > H - 14) { doc.addPage(); y = TOP }
    groupTable(g)
  }

  function title(g: ReportGroup, top: number, again = false) {
    doc.setFillColor(...NAVY).rect(M, top, W - 2 * M, 8.5, 'F')
    text(again ? `${g.name} (continúa)` : g.name, M + 3, top + 5.8, { size: 12, bold: true, color: [255, 255, 255] })
    const info = [payerText(g), g.rows.length ? count(g.rows.length, 'persona', 'personas') : '', g.extras.length && !g.rows.length ? count(g.qty, 'plato', 'platos') : count(g.qty, 'comida', 'comidas'), money(g.total)].filter(Boolean).join('  ·  ')
    text(info, W - M - 3, top + 5.7, { size: 9.5, color: [255, 255, 255], align: 'right' })
  }

  function groupTable(g: ReportGroup) {
    const startPage = doc.getNumberOfPages()
    title(g, y)
    // en las hojas siguientes del mismo grupo se repite su nombre arriba
    const next = { margin: { ...(base.margin as object), top: TOP + 8.5 }, willDrawPage: () => { if (doc.getNumberOfPages() > startPage) title(g, TOP, true) } }
    let at = y + 8.5
    if (g.rows.length) {
      const days = withDays ? r.days : []
      const [cNum, cMeal, cQty, cMoney, cState] = [7, 9.5, 14, 19, 14]
      const cDay = days.length > 14 ? (W - 2 * M - cNum - 45 - r.meals.length * cMeal - cQty - cMoney - cState) / days.length : 9.2
      const cName = W - 2 * M - cNum - days.length * cDay - r.meals.length * cMeal - cQty - cMoney - cState
      const D = 2 // primera columna de los días
      const T = D + days.length // primera columna de los totales
      const small = days.length > 14 ? { fontSize: 6.5, cellPadding: 0.4 } : {}
      autoTable(doc, {
        ...base,
        ...next,
        startY: at,
        head: [[
          'N.º', { content: 'Trabajador', styles: { halign: 'left' } },
          ...days.map((d): CellDef => ({ content: `${days.length > 14 ? dow(d)[0] : dow(d)}\n${d.slice(8)}`, styles: { fontSize: 7, cellPadding: 0.5, minCellHeight: 8 } })),
          ...r.meals.map((m): CellDef => ({ content: SHORT[m.name] ?? m.name, styles: { cellPadding: 0.5 } })),
          { content: 'Comidas', styles: { fontSize: 7.5, cellPadding: 0.5 } }, 'Total S/', 'Pago',
        ]],
        body: g.rows.map((p, i): RowInput => [
          { content: i + 1, styles: { halign: 'right', textColor: MUTED } },
          p.name,
          ...(withDays ? p.cells : []).map((c): CellDef => ({
            content: c.qty || c.mark || '',
            styles: { halign: 'center', fontStyle: 'bold', ...small, ...(c.qty >= 3 ? { textColor: OK, fillColor: OK_BG } : c.qty ? { textColor: BLUE, fillColor: BLUE_BG } : c.mark ? { textColor: WARN, fillColor: WARN_BG } : {}) },
          })),
          ...p.byMeal.map((n): CellDef => ({ content: n || '', styles: { halign: 'center' } })),
          { content: p.qty || '', styles: { halign: 'center', fontStyle: 'bold' } },
          { content: amount(p.total), styles: { halign: 'right', fontStyle: 'bold' } },
          p.due <= 0 ? '' : p.paid >= p.due ? { content: 'Pagó', styles: { halign: 'center', textColor: OK } } : { content: p.paid > 0 ? 'Parte' : 'Falta', styles: { halign: 'center', textColor: p.paid > 0 ? WARN : BAD } },
        ]),
        foot: [
          [
            { content: 'Comidas por día', colSpan: 2 },
            ...(withDays ? g.dayQty : []).map((n): CellDef => ({ content: n || '', styles: { halign: 'center', ...small } })),
            ...g.byMeal.map((n): CellDef => ({ content: n || '', styles: { halign: 'center', cellPadding: 0.5 } })),
            { content: g.qty, styles: { halign: 'center' } },
            { content: amount(g.total), styles: { halign: 'right' } }, '',
          ],
          ...(withDays ? [[
            { content: 'Soles por día', colSpan: 2 },
            ...g.dayTotal.map((n): CellDef => ({ content: n ? Math.round(n / 100) : '', styles: { halign: 'center', fontSize: days.length > 14 ? 5.5 : 7, cellPadding: 0.3 } })),
            { content: g.paid ? `Pagado ${money(g.paid)}` : '', colSpan: r.meals.length + 3, styles: { halign: 'right', textColor: OK } },
          ] as RowInput] : []),
        ],
        columnStyles: {
          0: { cellWidth: cNum }, 1: { cellWidth: cName, overflow: 'ellipsize' },
          ...Object.fromEntries(days.map((_, i) => [D + i, { cellWidth: cDay }])),
          ...Object.fromEntries(r.meals.map((_, i) => [T + i, { cellWidth: cMeal }])),
          [T + r.meals.length]: { cellWidth: cQty }, [T + r.meals.length + 1]: { cellWidth: cMoney }, [T + r.meals.length + 2]: { cellWidth: cState },
        },
      })
      at = endY()
    }
    if (g.extras.length) {
      autoTable(doc, {
        ...base,
        ...next,
        startY: at + (g.rows.length ? 2 : 0),
        head: [['Fecha', { content: 'Plato', styles: { halign: 'left' } }, { content: 'Para quién', styles: { halign: 'left' } }, 'Cantidad', 'Precio S/', 'Total S/']],
        body: g.extras.map((x): RowInput => [`${dow(x.date)} ${formatDate(x.date)}`, x.dish, x.forWhom, { content: x.qty, styles: right }, { content: amount(x.unitPrice), styles: right }, { content: amount(x.total), styles: { ...right, fontStyle: 'bold' } }]),
        columnStyles: { 0: { cellWidth: 30 }, 3: { cellWidth: 22 }, 4: { cellWidth: 25 }, 5: { cellWidth: 28 } },
      })
      at = endY()
    }
    y = at + 4
    if (g.without.length) note(`Sin comidas en esta campaña (${g.without.length}): ${g.without.join('; ')}.`, 7.5)
    y += 4
  }

  /* ---- Cabecera y pie de cada hoja */
  const pages = doc.getNumberOfPages()
  // sin grupos, la hoja que se abrió para los cuadros queda vacía
  if (!r.groups.length) doc.deletePage(pages)
  const last = doc.getNumberOfPages()
  for (let p = 1; p <= last; p++) {
    doc.setPage(p)
    if (p > 1) {
      text(`Comedor Fortuna · ${sector}`, M, 13, { size: 10, bold: true, color: NAVY })
      text(range, W - M, 13, { size: 10, color: NAVY, align: 'right' })
      doc.setDrawColor(...NAVY).setLineWidth(0.4).line(M, 15.5, W - M, 15.5)
    }
    text(`Hoja ${p} de ${last}`, W - M, H - 6, { size: 8, color: MUTED, align: 'right' })
  }
  return doc
}
