import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider, useAuth } from './auth'
import { Layout } from './components/Layout'
import { ToastProvider } from './components/ui'
import { db } from './db/schema'
import './index.css'
import { seedDefaults } from './lib/engine'
import { startAutoAbsent } from './lib/autoAbsent'
import { trackChanges } from './lib/cloud'
import { ErrorScreen } from './components/ErrorScreen'
import { CloudGate } from './components/CloudGate'
import { History, Reports, Settings, Users } from './pages/Admin'
import { Dashboard } from './pages/Dashboard'
import { Cobrar } from './pages/Cobrar'
import { Extras } from './pages/Extras'
import { Prices } from './pages/Prices'
import { Companies, CompanyDetail, GroupDetail, Groups } from './pages/Entities'
import { Payments, Pending, Settlements } from './pages/Finance'
import { Login } from './pages/Login'
import { Register } from './pages/Register'
import { Grid } from './pages/Grid'
import { Mark } from './pages/Mark'
import { WorkerDetail } from './pages/WorkerDetail'
import { Workers } from './pages/Workers'

if (localStorage.getItem('fortuna-theme') === 'dark') document.documentElement.classList.add('dark')
// Pedir al navegador que no borre los datos locales
navigator.storage?.persist?.().catch(() => {})
// con la base en línea: anotar cada cambio para enviarlo a los otros equipos
trackChanges(db)
startAutoAbsent(db)
seedDefaults(db).catch(console.error)

function App() {
  const { user, ready } = useAuth()
  if (!ready) return null
  if (!user) return <Login />
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Mark />} />
        <Route path="resumen" element={<Dashboard />} />
        <Route path="precio" element={<Prices />} />
        <Route path="registrar" element={<Register />} />
        <Route path="planilla" element={<Grid />} />
        <Route path="consumos" element={<History />} />
        <Route path="trabajadores" element={<Workers />} />
        <Route path="trabajadores/:id" element={<WorkerDetail />} />
        <Route path="grupos" element={<Groups />} />
        <Route path="grupos/:id" element={<GroupDetail />} />
        <Route path="empresas" element={<Companies />} />
        <Route path="empresas/:id" element={<CompanyDetail />} />
        <Route path="pendientes" element={<Pending />} />
        <Route path="cobrar" element={<Cobrar />} />
        <Route path="extras" element={<Extras />} />
        <Route path="pagos" element={<Payments />} />
        <Route path="liquidaciones" element={<Settlements />} />
        <Route path="reportes" element={<Reports />} />
        <Route path="usuarios" element={<Users />} />
        <Route path="configuracion" element={<Settings />} />
        <Route path="*" element={<Mark />} />
      </Route>
    </Routes>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorScreen>
    <HashRouter>
      <ToastProvider>
        <CloudGate>
          <AuthProvider>
            <App />
          </AuthProvider>
        </CloudGate>
      </ToastProvider>
    </HashRouter>
    </ErrorScreen>
  </StrictMode>,
)
