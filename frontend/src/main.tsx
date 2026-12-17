import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class RootErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error("[RootErrorBoundary] UI render error:", error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[var(--card)] border border-[var(--border)] rounded-2xl p-6 text-center space-y-4">
            <h1 className="text-lg font-bold">Interfeysni yuklashda xatolik</h1>
            <p className="text-sm text-[var(--secondary)]">
              Sahifani qayta yuklab ko‘ring. Muammo takrorlansa, konsol loglarini tekshiring.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-[var(--primary)] text-white text-sm font-medium hover:opacity-90 transition-opacity"
            >
              Sahifani yangilash
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

const container = document.getElementById("root");
if (!container) {
  throw new Error('Root element "#root" topilmadi.');
}

createRoot(container).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>
);
