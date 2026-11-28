import { createContext, useContext, useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { session, type Session } from "./api";

const Ctx = createContext<{ me: Session | null; login: (s: Session) => void; logout: () => void }>({ me: null, login: () => {}, logout: () => {} });
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Session | null>(session.get());
  const login = (s: Session) => { session.set(s); setMe(s); };
  const logout = () => { session.clear(); setMe(null); };
  return <Ctx.Provider value={{ me, login, logout }}>{children}</Ctx.Provider>;
}

export function RequireRole({ role, children }: { role: "STATE" | "CANDIDATE"; children: ReactNode }) {
  const { me } = useAuth();
  if (!me) return <Navigate to="/login" replace />;
  if (me.user.role !== role) return <p role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">Forbidden: this page is for the {role.toLowerCase()} role.</p>;
  return <>{children}</>;
}
