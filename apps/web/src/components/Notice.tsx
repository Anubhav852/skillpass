import type { ReactNode } from "react";

// Plain boxes for the screen states every page needs: loading, empty, error.
export function Loading({ text = "Loading..." }: { text?: string }) {
  return <p className="text-slate-500">{text}</p>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded border border-dashed border-slate-300 p-4 text-slate-500">{children}</p>;
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-red-800">
      {children}
    </p>
  );
}
