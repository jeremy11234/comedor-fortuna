import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { useUser } from '../auth'
import { db } from '../db/schema'
import { can, exportBackup, resetRecords } from '../lib/engine'
import { downloadFile } from '../lib/hooks'
import { Button, Modal, useToast } from './ui'

/** Ventana para borrar comidas, marcas, deudas y pagos, conservando al personal. */
export function ResetModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const user = useUser()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const counts = useLiveQuery(async () => ({ c: await db.consumptions.count(), p: await db.payments.count(), w: await db.workers.count() }), [open])
  const run = async () => {
    setBusy(true)
    try {
      // copia de lo anterior por si acaso (en el visor de prueba la descarga puede no funcionar)
      try {
        downloadFile(`copia-antes-de-empezar-de-cero-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportBackup(db)), 'application/json')
      } catch {
        /* sin descarga */
      }
      await resetRecords(db, user)
      await db.settings.put({ key: 'resetOffer', value: 'hecho' })
      toast.ok('Listo: comidas y deudas borradas. El personal y los grupos se conservan.')
      onClose()
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }
  if (!can(user, 'respaldo')) return null
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Empezar de cero"
      footer={<><Button variant="secondary" onClick={onClose}>Ahora no</Button><Button variant="danger" disabled={busy} onClick={run}>{busy ? 'Borrando…' : 'Sí, borrar comidas y deudas'}</Button></>}
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>Se borrarán <b>{counts?.c.toLocaleString('es-PE') ?? '…'} comidas registradas</b>, las marcas (DL, No vino), todas las deudas, {counts?.p ?? 0} pagos y las liquidaciones.</p>
        <p>Se conservan los <b>{counts?.w ?? '…'} trabajadores</b>, los grupos y contratas, quién paga cada uno y los precios.</p>
        <p className="text-muted">Esto no se puede deshacer en la app. Antes de borrar se intenta descargar una copia de seguridad.</p>
      </div>
    </Modal>
  )
}
