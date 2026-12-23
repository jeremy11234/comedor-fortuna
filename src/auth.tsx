import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { db, type User } from './db/schema'

/**
 * Por pedido del usuario, por ahora la app NO pide usuario ni contraseña:
 * entra directo con el administrador del equipo. El sistema de usuarios sigue
 * existiendo por dentro (auditoría y permisos) para activarlo más adelante.
 */
export const LOGIN_ENABLED = false

const KEY = 'fortuna-session'

interface AuthState {
  user: User | null
  ready: boolean
  signIn: (u: User) => void
  signOut: () => void
}

const Ctx = createContext<AuthState>({ user: null, ready: false, signIn: () => {}, signOut: () => {} })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    ;(async () => {
      const raw = sessionStorage.getItem(KEY)
      const id = raw ? (JSON.parse(raw) as { id: string }).id : null
      let u = id ? await db.users.get(id) : undefined
      if (!u && !LOGIN_ENABLED) u = (await db.users.toArray()).find((x) => x.active && x.role === 'admin')
      if (u?.active) setUser(u)
      setReady(true)
    })()
  }, [])

  const signIn = useCallback((u: User) => {
    sessionStorage.setItem(KEY, JSON.stringify({ id: u.id, at: Date.now() }))
    setUser(u)
  }, [])
  const signOut = useCallback(() => {
    sessionStorage.removeItem(KEY)
    setUser(null)
  }, [])

  return <Ctx.Provider value={{ user, ready, signIn, signOut }}>{children}</Ctx.Provider>
}

export function useAuth() {
  return useContext(Ctx)
}

export function useUser(): User {
  const { user } = useContext(Ctx)
  if (!user) throw new Error('Sin sesión')
  return user
}
