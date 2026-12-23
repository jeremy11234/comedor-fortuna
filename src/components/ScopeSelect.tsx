import type { Company, Group } from '../db/schema'

/**
 * Selector de grupo o empresa sin opciones repetidas:
 * una empresa con un solo grupo aparece una sola vez, con su nombre;
 * una empresa con varios grupos muestra "Todos los grupos" y luego cada grupo.
 */
export function ScopeOptions({ companies, groups: all }: { companies: Company[]; groups: Group[] }) {
  // los platos extras se registran en su propia pantalla
  const groups = all.filter((g) => g.name !== 'Platos extras')
  const sorted = [...companies].sort((a, b) => a.name.localeCompare(b.name))
  const single = sorted.filter((c) => groups.filter((g) => g.companyId === c.id && g.active).length <= 1)
  const multi = sorted.filter((c) => !single.includes(c))
  return (
    <>
      {multi.map((c) => {
        const gs = groups.filter((g) => g.companyId === c.id && g.active).sort((a, b) => a.name.localeCompare(b.name))
        return (
          <optgroup key={c.id} label={c.name}>
            <option value={`c:${c.id}`}>Todos los grupos de {c.name}</option>
            {gs.map((g) => <option key={g.id} value={`g:${g.id}`}>{g.name}</option>)}
          </optgroup>
        )
      })}
      {single.length > 0 && (
        <optgroup label="Contratas y otros">
          {single.map((c) => <option key={c.id} value={`c:${c.id}`}>{c.name}</option>)}
        </optgroup>
      )}
    </>
  )
}
