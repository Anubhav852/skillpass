import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router-dom";
import { z } from "zod";
import { api, type Session } from "../lib/api";
import { useAuth } from "../lib/auth";
import { btn, card, ErrorBox, input } from "../lib/ui";

const schema = z
  .object({ role: z.enum(["STATE", "CANDIDATE"]), phone: z.string().trim().optional() })
  .refine((v) => v.role === "STATE" || (v.phone && v.phone.length >= 5), { message: "A candidate needs a phone number", path: ["phone"] });

export default function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const f = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { role: "STATE" } });
  const m = useMutation({
    mutationFn: (v: z.infer<typeof schema>) => api<Session>("cert", "/auth/demo-login", { method: "POST", auth: false, body: { role: v.role, phone: v.phone || undefined } }),
    onSuccess: (s) => { login(s); nav(s.user.role === "STATE" ? "/state" : "/candidate"); },
  });
  return (
    <form onSubmit={f.handleSubmit((v) => m.mutate(v))} className={`${card} max-w-sm space-y-3`}>
      <h1 className="text-lg font-semibold">Demo sign-in</h1>
      <label className="block text-sm">Role
        <select className={input} {...f.register("role")}><option value="STATE">State office</option><option value="CANDIDATE">Candidate</option></select>
      </label>
      <label className="block text-sm">Phone (candidates only)
        <input className={input} placeholder="+91…" {...f.register("phone")} />
      </label>
      {f.formState.errors.phone && <p role="alert" className="text-xs text-red-700">{f.formState.errors.phone.message}</p>}
      {m.isError && <ErrorBox error={m.error} />}
      <button className={btn} disabled={m.isPending}>{m.isPending ? "Signing in…" : "Sign in"}</button>
      <p className="text-xs text-slate-500">Demo identity only. A real deployment uses an identity provider and OTP.</p>
    </form>
  );
}
