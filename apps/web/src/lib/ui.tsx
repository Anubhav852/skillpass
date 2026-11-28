import { zodResolver } from "@hookform/resolvers/zod";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { errorText } from "./api";

export const card = "rounded border border-slate-300 bg-white p-4";
export const btn = "rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50";
export const btn2 = "rounded border border-slate-400 px-3 py-1.5 text-sm hover:bg-slate-100 disabled:opacity-50";
export const input = "w-full rounded border border-slate-400 px-2 py-1.5 text-sm";

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">
      {errorText(error)} {onRetry && <button className="underline" onClick={onRetry}>Retry</button>}
    </div>
  );
}

export const Success = ({ children }: { children: ReactNode }) => (
  <p role="status" className="rounded border border-green-300 bg-green-50 p-2 text-sm text-green-800">{children}</p>
);

// Loading, error and empty states for every list.
export function Async<T>({ q, isEmpty, empty = "Nothing here yet.", children }: { q: UseQueryResult<T>; isEmpty?: (d: T) => boolean; empty?: string; children: (d: T) => ReactNode }) {
  if (q.isPending) return <p className="text-sm text-slate-600">Loading…</p>;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />;
  if (isEmpty?.(q.data)) return <p className="text-sm text-slate-600">{empty}</p>;
  return <>{children(q.data)}</>;
}

const colors: Record<string, string> = {
  VALID: "bg-green-100 text-green-800", CANCELLED: "bg-red-100 text-red-800", REPLACED: "bg-amber-100 text-amber-800", NOT_FOUND: "bg-slate-200 text-slate-700",
  PENDING: "bg-amber-100 text-amber-800", APPROVED: "bg-green-100 text-green-800", REJECTED: "bg-red-100 text-red-800",
};
export const Badge = ({ status }: { status: string }) => <span className={`rounded px-2 py-0.5 text-xs font-medium ${colors[status] ?? "bg-slate-100"}`}>{status}</span>;

const reasonSchema = z.object({ reason: z.string().trim().min(5, "Give a reason of at least 5 characters").max(500) });

// A one-field form (reason) used for cancel, approve and reject.
export function ReasonForm({ label, onSubmit, pending, danger }: { label: string; onSubmit: (reason: string) => void; pending?: boolean; danger?: boolean }) {
  const f = useForm<{ reason: string }>({ resolver: zodResolver(reasonSchema) });
  return (
    <form onSubmit={f.handleSubmit((v) => { onSubmit(v.reason); f.reset(); })} className="flex flex-wrap items-start gap-2">
      <div>
        <input aria-label="Reason" placeholder="Reason" className={input} {...f.register("reason")} />
        {f.formState.errors.reason && <p role="alert" className="text-xs text-red-700">{f.formState.errors.reason.message}</p>}
      </div>
      <button type="submit" disabled={pending} className={danger ? "rounded bg-red-700 px-3 py-1.5 text-sm text-white disabled:opacity-50" : btn}>{label}</button>
    </form>
  );
}
