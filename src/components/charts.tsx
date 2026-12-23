import { money } from '../lib/money'
import { Empty } from './ui'

/** Barras horizontales de una sola serie: un solo color, etiqueta y valor en texto. */
export function BarList({ items }: { items: { label: string; value: number; muted?: boolean }[] }) {
  const max = Math.max(...items.map((i) => i.value), 0)
  if (!items.length || max === 0) return <Empty>Sin datos en el periodo.</Empty>
  return (
    <ul className="flex flex-col gap-3">
      {items.map((i) => (
        <li key={i.label} title={`${i.label}: ${money(i.value)}`} className="group">
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate text-ink">{i.label}</span>
            <span className="num shrink-0 font-medium text-ink">{money(i.value)}</span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-line/60">
            <div className={`h-2.5 rounded-full transition-opacity group-hover:opacity-80 ${i.muted ? 'bg-muted/60' : 'bg-primary'}`} style={{ width: `${Math.max(1, (i.value / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  )
}
