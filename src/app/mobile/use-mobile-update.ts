import { useEffect, useState } from "react";

export function useMobileUpdate(paused: boolean) {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let request: AbortController | undefined;

    async function check() {
      if (document.visibilityState !== "visible" || request) return;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch("/mobile/version", {
          cache: "no-store", signal: controller.signal
        });
        if (!response.ok) return;
        const { version } = await response.json();
        if (document.visibilityState === "visible" && !controller.signal.aborted && typeof version === "string" && version) {
          setAvailable(version !== process.env.MOBILE_BUILD_ID);
        }
      } catch {
        // Sem conexão, preservar a tela e tentar na próxima retomada.
      } finally {
        window.clearTimeout(timeout);
        request = undefined;
      }
    }

    function restore(event: PageTransitionEvent) {
      if (event.persisted) void check();
    }
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", restore);
    return () => {
      request?.abort();
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  useEffect(() => {
    if (available && !paused && document.visibilityState === "visible") window.location.reload();
  }, [available, paused]);
}
