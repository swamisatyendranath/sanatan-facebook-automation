import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";

class StudioErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("Sanatan Studio runtime error:", error, info);
  }

  async handleResetCache() {
    try {
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // Ignore cleanup failures before hard reload.
    }
    window.location.reload();
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          padding: 24,
          background: "#0b0b0d",
          color: "#f3ead9",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}>
          <div style={{
            maxWidth: 520,
            width: "100%",
            padding: 24,
            borderRadius: 14,
            border: "1px solid #5a4320",
            background: "#15120d",
          }}>
            <div style={{ fontSize: 12, letterSpacing: "0.08em", color: "#d4af37", marginBottom: 8 }}>
              SANATAN AI VIDEO STUDIO · RECOVERY MODE
            </div>
            <h2 style={{ margin: "0 0 10px", fontSize: 20 }}>Studio encountered a display error</h2>
            <p style={{ margin: "0 0 14px", fontSize: 13, color: "#cfc6b4", lineHeight: 1.5 }}>
              {this.state.error?.message || String(this.state.error)}
            </p>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => window.location.reload()}
                style={{
                  padding: "9px 14px",
                  borderRadius: 8,
                  border: "none",
                  background: "#d4af37",
                  color: "#111",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Reload Studio
              </button>
              <button
                type="button"
                onClick={() => this.handleResetCache()}
                style={{
                  padding: "9px 14px",
                  borderRadius: 8,
                  border: "1px solid #4d3c22",
                  background: "#1d1912",
                  color: "#f3ead9",
                  cursor: "pointer",
                }}
              >
                Clear Cached Shell &amp; Reload
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", () => {
    window.location.reload();
  });
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).then((reg) => {
      reg.update().catch(() => {});
    }).catch((error) => {
      console.error("Service worker registration failed:", error);
    });
  });
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <StudioErrorBoundary>
      <App />
    </StudioErrorBoundary>
  </React.StrictMode>
);
