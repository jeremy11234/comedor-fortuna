import { Component, type ReactNode } from 'react'

/** Si una pantalla falla, en vez de quedar en blanco se avisa y se puede volver a abrir. Los datos no se tocan. */
export class ErrorScreen extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg p-6">
        <div role="alert" className="w-full max-w-sm rounded-3xl bg-surface p-6 text-center shadow-xl">
          <h1 className="text-xl font-bold">Esta pantalla tuvo un problema</h1>
          <p className="mt-2 text-sm text-muted">Lo que marcaste sigue guardado. Toca el botón para volver a abrir la app.</p>
          <button type="button" className="mt-4 h-12 w-full rounded-lg bg-primary font-medium text-on-primary" onClick={() => { location.hash = '#/'; location.reload() }}>
            Volver a abrir
          </button>
          <p className="mt-3 break-words text-xs text-muted">{this.state.error.message}</p>
        </div>
      </div>
    )
  }
}
