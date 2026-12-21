import { useEffect, useRef } from "react";

export function ApprovalAlert({ message }: { message: string }) {
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (message) alert.current?.focus();
  }, [message]);

  if (!message) return null;
  return (
    <div ref={alert} tabIndex={-1} role="alert"
      className="mt-4 rounded-md border border-rose-300 bg-rose-50 p-3 text-sm font-medium text-rose-950">
      {message}
    </div>
  );
}
