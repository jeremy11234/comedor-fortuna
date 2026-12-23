import { FileSpreadsheet, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAuth } from '../auth'
import { db } from '../db/schema'
import { importExcelData, importSectorData, isExcelData, isSectorData, type ExcelData } from '../lib/importExcel'
import { money } from '../lib/money'
import { CLOUD_ENABLED } from '../lib/cloud'
import { setSectorId } from '../lib/hooks'
import { MAIN_COMPANY } from '../lib/organize'
import { Button, Modal, useToast } from './ui'

/** Archivo de datos que acompaña a la app solo en la copia privada (no va en el código). */
const BUNDLED = './datos/comedor.json'
const RELOAD_KEY = 'fortuna-recarga-excel-2026-12-23'

export function useBundledData() {
  const [data, setData] = useState<ExcelData | null>(null)
  useEffect(() => {
    fetch(BUNDLED, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setData(isExcelData(j) ? j : null))
      .catch(() => setData(null))
  }, [])
  return data
}

export async function readDataFile(file: File): Promise<ExcelData> {
  const j = JSON.parse(await file.text())
  if (!isExcelData(j)) throw new Error('Ese archivo no es un archivo de datos de los Excel del comedor.')
  return j
}

/** Botones y confirmación para reemplazar los datos del equipo por los de los Excel. */
export function ExcelImportButtons({ variant = 'secondary', size, confirm = true }: { variant?: 'primary' | 'secondary'; size?: 'lg'; confirm?: boolean }) {
  const bundled = useBundledData()
  const { signIn } = useAuth()
  const toast = useToast()
  const [pending, setPending] = useState<ExcelData | null>(null)
  const [busy, setBusy] = useState(false)

  async function run(data: ExcelData) {
    setBusy(true)
    try {
      const { user, summary } = await importExcelData(db, data)
      localStorage.setItem(RELOAD_KEY, new Date().toISOString()) // ya cargado: no repetir la recarga única
      localStorage.removeItem(CORTADA_KEY) // se borró todo: Cortada se vuelve a cargar al abrir
      const main = await db.companies.filter((c) => c.name === MAIN_COMPANY).first()
      if (main) setSectorId(main.id)
      signIn(user)
      toast.ok(summary.consumptions ? `Cargados ${summary.workers} trabajadores y ${summary.consumptions.toLocaleString('es-PE')} consumos (${money(summary.total)}).` : `Cargados ${summary.workers} trabajadores con sus grupos. Sin comidas ni deudas: empiezas de cero.`)
      setPending(null)
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }
  const ask = (d: ExcelData) => (confirm ? setPending(d) : run(d))
  const workers = (d: ExcelData) => d.workers.length
  return (
    <>
      {bundled && (
        <Button size={size} variant={variant} disabled={busy} onClick={() => ask(bundled)}>
          <FileSpreadsheet size={18} /> {busy ? 'Cargando…' : bundled.consumptions.length ? 'Cargar los datos de mis Excel' : 'Cargar trabajadores de mis Excel'}
        </Button>
      )}
      <label className={`inline-flex ${size === 'lg' ? 'h-14 px-6 text-base' : 'h-11 text-sm'} cursor-pointer items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 font-medium text-ink hover:bg-bg`}>
        <Upload size={16} /> Cargar archivo de datos de Excel
        <input
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            try {
              ask(await readDataFile(f))
            } catch (err) {
              toast.error(err)
            }
          }}
        />
      </label>
      <Modal
        open={!!pending}
        onClose={() => setPending(null)}
        title="Cargar los datos de los Excel"
        footer={<><Button variant="secondary" onClick={() => setPending(null)}>Cancelar</Button><Button variant="danger" disabled={busy} onClick={() => run(pending!)}>{busy ? 'Cargando…' : 'Reemplazar datos'}</Button></>}
      >
        <p className="text-sm">
          Se cargarán {pending && workers(pending)} trabajadores con sus grupos y contratas{pending?.consumptions.length ? ` y ${pending.consumptions.length.toLocaleString('es-PE')} consumos del 09/11/2026 al 20/12/2026.` : ', sin comidas ni deudas.'}
          <b> Todo lo que hay ahora en este equipo se reemplaza.</b> Si ya registraste algo que quieres guardar, descarga antes una copia de seguridad.
        </p>
      </Modal>
    </>
  )
}

/** Resumen de la última carga desde Excel, para revisar contra los cuadros. */
export function ExcelImportReport({ info }: { info: { at: string; checks: ExcelData['checks']; notes: string[]; stats?: ExcelData['stats'] } }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-left">
          <thead className="text-xs uppercase text-muted">
            <tr><th className="py-1.5 pr-3">Hoja del Excel</th><th className="pr-3">Periodo</th><th className="pr-3 text-right">Total en el Excel</th><th className="pr-3 text-right">Cargado</th><th>Estado</th></tr>
          </thead>
          <tbody className="tnum">
            {info.checks.map((c, i) => {
              const ok = c.imported === c.excelRows
              return (
                <tr key={i} className="border-t border-line">
                  <td className="py-1.5 pr-3">{c.sheet}</td>
                  <td className="pr-3">{c.from.slice(8, 10)}/{c.from.slice(5, 7)}–{c.to.slice(8, 10)}/{c.to.slice(5, 7)}</td>
                  <td className="pr-3 text-right">{money((c.excelTotal ?? c.excelRows) * 100)}</td>
                  <td className="pr-3 text-right">{money(c.imported * 100)}</td>
                  <td className={ok && c.excelTotal === c.excelRows ? 'text-ok' : 'text-warn'}>{ok && c.excelTotal === c.excelRows ? 'Cuadra' : 'Revisar'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!!info.stats?.ambiguousDays && (
        <p className="text-muted">En {info.stats.ambiguousDays} días el Excel solo dice el importe (S/ 12, 24, 15 o 30), no qué comida fue. Se repartió así: 1 comida al llegar = cena, al irse = desayuno, en otro día = almuerzo; 2 comidas = almuerzo y cena, o desayuno y almuerzo el día de salida.</p>
      )}
      {info.notes.length > 0 && (
        <ul className="list-disc pl-5 text-muted">{info.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
      )}
    </div>
  )
}


const CORTADA_FILE = './datos/cortada.json'
const CORTADA_KEY = 'fortuna-carga-cortada-2026-12-23'

/**
 * Cargas únicas al abrir la app, en orden:
 * 1. (23/12/2026) borrar lo registrado de prueba y dejar Fortuna 0 con sus Excel completos;
 * 2. (23/12/2026) cargar Fortuna Cortada desde sus Excel, sin tocar Fortuna 0.
 * Cada una se hace una sola vez en cada equipo.
 */
export function OneTimeExcelReload() {
  const { user, signIn } = useAuth()
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    if (CLOUD_ENABLED) return // con la base en línea, los datos vienen de la base, no de archivos
    let alive = true
    const getJson = (url: string) => fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    ;(async () => {
      let u = user
      if (!localStorage.getItem(RELOAD_KEY)) {
        setBusy('Fortuna 0')
        const j = await getJson(BUNDLED)
        if (!alive || !isExcelData(j) || !j.consumptions.length) return
        const { user: nu, summary } = await importExcelData(db, j)
        const main = await db.companies.filter((c) => c.name === MAIN_COMPANY).first()
        if (main) setSectorId(main.id)
        localStorage.setItem(RELOAD_KEY, new Date().toISOString())
        localStorage.removeItem(CORTADA_KEY) // la recarga borró todo: Cortada se vuelve a cargar
        signIn(nu)
        u = nu
        toast.ok(`Fortuna 0 quedó con tus Excel: ${summary.workers} trabajadores y ${summary.consumptions.toLocaleString('es-PE')} comidas (${money(summary.total)}).`)
      }
      if (!localStorage.getItem(CORTADA_KEY)) {
        if (!u) u = (await db.users.toArray()).find((x) => x.active && x.role === 'admin') ?? null
        if (alive) setBusy('Fortuna Cortada') // se muestra desde ya: el archivo tarda en bajar
        const j = await getJson(CORTADA_FILE)
        if (!alive || !u || !isSectorData(j)) return
        const s = await importSectorData(db, u, j)
        localStorage.setItem(CORTADA_KEY, new Date().toISOString())
        toast.ok(`Fortuna Cortada quedó con sus Excel: ${s.workers} trabajadores y ${s.consumptions.toLocaleString('es-PE')} comidas (${money(s.total)}).`)
      }
    })()
      .catch((e) => toast.error(e))
      .finally(() => alive && setBusy(null))
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (!busy) return null
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div role="status" className="w-full max-w-sm rounded-3xl bg-surface p-6 text-center shadow-xl">
        <div className="mx-auto mb-3 h-10 w-10 animate-spin rounded-full border-4 border-line border-t-primary" />
        <p className="text-lg font-semibold">Cargando tus Excel en {busy}…</p>
        <p className="mt-1 text-sm text-muted">Tarda unos segundos. No cierres la app.</p>
      </div>
    </div>
  )
}
