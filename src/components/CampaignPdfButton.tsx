import { FileDown, Share2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { db } from '../db/schema'
import type { Period } from '../lib/dates'
import { formatDate } from '../lib/dates'
import { buildCampaignReport } from '../lib/campaignReport'
import { saveBlob, useLookups } from '../lib/hooks'
import { useSector } from './Sector'
import { Button, Modal, useToast } from './ui'

const loadPdf = () => import('../lib/campaignPdf')

/** En el celular y la tablet se usa la hoja de compartir (Guardar en Archivos, WhatsApp, imprimir). */
const canShare = (file: File) => window.matchMedia('(pointer: coarse)').matches && !!navigator.canShare?.({ files: [file] })

/** Descarga el reporte del periodo en PDF: todos los grupos del sector con su gente y sus comidas. */
export function CampaignPdfButton({ period, label = 'Descargar PDF' }: { period: Pick<Period, 'from' | 'to'>; label?: string }) {
  const L = useLookups()
  const [sector] = useSector(L)
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState<File | null>(null)
  // se trae de una vez para que esté listo aunque después se vaya el internet o cambie la versión
  useEffect(() => { loadPdf().catch(() => {}) }, [])

  const make = async () => {
    setBusy(true)
    try {
      const { campaignPdf, campaignPdfName } = await loadPdf()
      const report = await buildCampaignReport(db, sector, period)
      if (!report.groups.length) throw new Error(`No hay comidas anotadas del ${formatDate(period.from)} al ${formatDate(period.to)}.`)
      const file = new File([campaignPdf(report).output('blob')], campaignPdfName(report), { type: 'application/pdf' })
      // el iPhone solo deja compartir justo después de tocar un botón: por eso se pide un segundo toque
      if (canShare(file)) setReady(file)
      else {
        saveBlob(file.name, file)
        toast.ok('Reporte descargado en PDF.')
      }
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }
  const share = async () => {
    if (!ready) return
    try {
      await navigator.share({ files: [ready] })
      setReady(null)
    } catch (e) {
      if ((e as Error).name === 'AbortError') return // cerró la hoja sin elegir
      saveBlob(ready.name, ready)
      setReady(null)
    }
  }

  return (
    <>
      <Button variant="secondary" disabled={busy || !sector} onClick={make}><FileDown size={16} /> {busy ? 'Preparando…' : label}</Button>
      <Modal open={!!ready} onClose={() => setReady(null)} title="El reporte está listo" footer={<Button onClick={share}><Share2 size={16} /> Guardar o enviar</Button>}>
        <p className="text-sm">Campaña del {formatDate(period.from)} al {formatDate(period.to)}. Toca "Guardar o enviar" para guardarlo en Archivos, mandarlo por WhatsApp o imprimirlo.</p>
      </Modal>
    </>
  )
}
