import { useLiveQuery } from 'dexie-react-hooks'
import { Download, Printer } from 'lucide-react'
import { useState } from 'react'
import { useUser } from '../auth'
import { db, type PayerType } from '../db/schema'
import { formatDate, formatDateTime, type Period } from '../lib/dates'
import { accountView, can, voidConsumption } from '../lib/engine'
import { downloadFile, fullName, toCSV, useLookups } from '../lib/hooks'
import { money } from '../lib/money'
import { Badge, Button, Card, DataTable, Field, Input, Modal, Money, Stat, useToast } from './ui'

/** Estado de cuenta de un trabajador, grupo o empresa para un periodo. */
export function AccountPanel({ type, id, period, title }: { type: PayerType; id: string; period: Period; title: string }) {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const v = useLiveQuery(() => accountView(db, type, id, period.from, period.to), [type, id, period.from, period.to])
  const comedor = useLiveQuery(() => db.settings.get('comedorName'))
  const [voiding, setVoiding] = useState<{ id: string; reason: string } | null>(null)
  if (!L || !v) return null

  const showWho = type !== 'trabajador'
  function exportCSV() {
    const rows: (string | number)[][] = [
      [String(comedor?.value ?? 'Comedor'), `Estado de cuenta: ${title}`],
      ['Periodo', period.label, period.from, period.to],
      ['Generado', new Date().toLocaleString('es-PE')],
      [],
      ['Fecha', 'DNI', 'Trabajador', 'Empresa', 'Grupo', 'Comida', 'Cantidad', 'Precio unitario', 'Importe'],
      ...v!.consumptions.map((c) => {
        const w = L!.worker(c.workerId)
        return [c.date, w?.docNumber ?? '', fullName(w), L!.company(c.companyId)?.name ?? '', L!.group(c.groupId)?.name ?? '', L!.meal(c.mealTypeId)?.name ?? '', c.qty, (c.unitPrice / 100).toFixed(2), (c.total / 100).toFixed(2)]
      }),
      [],
      ['Total consumido', '', '', '', '', '', v!.qty, '', (v!.consumed / 100).toFixed(2)],
      ['Cargado a esta cuenta', (v!.charged / 100).toFixed(2)],
      ['Pagos del periodo', (v!.paid / 100).toFixed(2)],
      ['Saldo pendiente al cierre', (v!.balance / 100).toFixed(2)],
    ]
    downloadFile(`estado-cuenta-${title.replace(/[^\w]+/g, '-')}-${period.from}-${period.to}.csv`, toCSV(rows))
  }

  return (
    <div className="print-area flex flex-col gap-4">
      <div className="hidden print:block">
        <div className="text-lg font-semibold">{String(comedor?.value ?? 'Comedor')}</div>
        <div>
          Estado de cuenta: <b>{title}</b>
        </div>
        <div>
          Periodo: {period.label} ({formatDate(period.from)} – {formatDate(period.to)}) · Generado: {new Date().toLocaleString('es-PE')}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Consumido en el periodo" value={<Money value={v.consumed} />} sub={`${v.qty} servicios`} />
        <Stat label="Cargado a esta cuenta" value={<Money value={v.charged} />} sub={type === 'trabajador' ? 'Lo que le corresponde pagar' : 'Lo que paga como responsable'} />
        <Stat label="Pagos del periodo" value={<Money value={v.paid} />} tone="ok" />
        <Stat label="Saldo pendiente" value={<Money value={v.balance} />} tone={v.balance > 0 ? 'bad' : 'ok'} sub={`Acumulado al ${formatDate(period.to)}`} />
      </div>
      {showWho && v.workersCharged > 0 && (
        <div className="rounded-lg border border-line bg-surface p-3 text-sm">
          Además, <b className="num">{money(v.workersCharged)}</b> de estos consumos corresponden pagarlos a los propios trabajadores (figuran en sus cuentas individuales, no se suman aquí).
        </div>
      )}
      <Card
        title="Resumen por comida"
        actions={
          <span className="no-print flex gap-2">
            <Button size="sm" variant="secondary" onClick={exportCSV}>
              <Download size={16} /> Excel / CSV
            </Button>
            <Button size="sm" variant="secondary" onClick={() => window.print()}>
              <Printer size={16} /> Imprimir / PDF
            </Button>
          </span>
        }
      >
        <DataTable
          rows={L.meals.filter((m) => v.byMeal[m.id])}
          rowKey={(m) => m.id}
          empty="Sin consumos en el periodo."
          columns={[
            { key: 'm', header: 'Comida', primary: true, render: (m) => m.name },
            { key: 'q', header: 'Cantidad', align: 'right', render: (m) => v.byMeal[m.id].qty },
            { key: 'a', header: 'Importe', align: 'right', render: (m) => <Money value={v.byMeal[m.id].amount} /> },
          ]}
          footer={
            <tr>
              <td className="px-3 py-2">Total</td>
              <td className="num px-3 py-2 text-right">{v.qty}</td>
              <td className="num px-3 py-2 text-right">{money(v.consumed)}</td>
            </tr>
          }
        />
      </Card>
      <Card title={`Detalle de consumos (${v.consumptions.length})`}>
        <DataTable
          rows={v.consumptions}
          rowKey={(c) => c.id}
          empty="Sin consumos en el periodo."
          columns={[
            { key: 'd', header: 'Fecha', primary: true, render: (c) => formatDate(c.date) },
            ...(showWho ? [{ key: 'w', header: 'Trabajador', render: (c: (typeof v.consumptions)[number]) => fullName(L.worker(c.workerId)) }] : []),
            ...(type !== 'grupo' ? [{ key: 'g', header: 'Grupo', wideOnly: true, render: (c: (typeof v.consumptions)[number]) => L.group(c.groupId)?.name }] : []),
            { key: 'm', header: 'Comida', render: (c) => L.meal(c.mealTypeId)?.name },
            { key: 'q', header: 'Cant.', align: 'right', render: (c) => c.qty },
            { key: 'p', header: 'Precio', align: 'right', wideOnly: true, render: (c) => <Money value={c.unitPrice} /> },
            { key: 't', header: 'Importe', align: 'right', primary: true, render: (c) => <Money value={c.total} /> },
            ...(can(user, 'anularConsumo')
              ? [
                  {
                    key: 'x',
                    header: '',
                    render: (c: (typeof v.consumptions)[number]) => (
                      <button className="no-print text-xs font-medium text-bad hover:underline" onClick={() => setVoiding({ id: c.id, reason: '' })}>
                        Anular
                      </button>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </Card>
      <Card title={`Pagos del periodo (${v.payments.length})`}>
        <DataTable
          rows={v.payments}
          rowKey={(p) => p.id}
          empty="Sin pagos en el periodo."
          columns={[
            { key: 'd', header: 'Fecha', primary: true, render: (p) => formatDate(p.date) },
            { key: 'm', header: 'Medio', render: (p) => p.method },
            { key: 'r', header: 'N.º operación', render: (p) => p.reference ?? '—' },
            { key: 'b', header: 'Pagó', render: (p) => p.paidBy },
            { key: 'c', header: 'Registrado', wideOnly: true, render: (p) => formatDateTime(p.createdAt) },
            { key: 'a', header: 'Importe', align: 'right', primary: true, render: (p) => <Money value={p.amount} /> },
          ]}
        />
      </Card>
      <Modal
        open={!!voiding}
        onClose={() => setVoiding(null)}
        title="Anular consumo"
        footer={
          <>
            <Button variant="secondary" onClick={() => setVoiding(null)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              disabled={!voiding?.reason.trim()}
              onClick={() =>
                voiding &&
                voidConsumption(db, user, voiding.id, voiding.reason).then(() => {
                  toast.ok('Consumo anulado. Queda en el historial con su motivo.')
                  setVoiding(null)
                }, toast.error)
              }
            >
              Anular
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">El consumo no se borra: queda marcado como anulado y deja de sumar en todas las cuentas.</p>
        <Field label="Motivo de la anulación" className="mt-3">
          <Input autoFocus value={voiding?.reason ?? ''} onChange={(e) => voiding && setVoiding({ ...voiding, reason: e.target.value })} />
        </Field>
      </Modal>
      <div className="hidden print:block">
        <Badge>Documento generado por el sistema</Badge>
      </div>
    </div>
  )
}
