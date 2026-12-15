import { useEffect, useState } from "react";
import "./engine/ocean.css";
/* The engine (three.js / WebGL2) binds to the static chrome in index.html by
   element id and boots itself on import — it must evaluate after that DOM is
   parsed, which a module script guarantees. */
import "./engine/main.js";

/* React supervises the engine: any uncaught runtime error or unhandled
   rejection is surfaced in a readable overlay instead of a silent black
   canvas. The overlay can be dismissed with a click. */
export default function App() {
  const [fault, setFault] = useState<string | null>(null);

  useEffect(() => {
    const onError = (e: ErrorEvent) => {
      if (e.message && /ResizeObserver/.test(e.message)) return;
      setFault(e.message || "Unknown error");
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      const r = e.reason;
      setFault(r instanceof Error ? r.message : String(r));
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  if (!fault) return null;
  return (
    <div
      role="alert"
      onClick={() => setFault(null)}
      style={{
        position: "fixed",
        left: 10,
        bottom: 10,
        zIndex: 70,
        maxWidth: "min(560px, calc(100vw - 20px))",
        padding: "8px 12px",
        borderRadius: 8,
        cursor: "pointer",
        font: "11px/1.5 ui-monospace, Menlo, Consolas, monospace",
        color: "#ffb4b4",
        background: "rgba(40,8,8,.82)",
        border: "1px solid rgba(255,120,120,.3)",
        backdropFilter: "blur(8px)",
      }}
    >
      OCEAN.LAB · {fault} <span style={{ opacity: 0.6 }}>(клик — скрыть)</span>
    </div>
  );
}
