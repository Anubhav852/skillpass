import { Link, useNavigate } from "react-router-dom";
import type { ReactNode } from "react";
import { useAuth } from "../auth";
import { roleConfig } from "../roles";

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3">
          <Link to="/" className="font-semibold">
            SkillPass
          </Link>
          {user ? (
            <div className="flex items-center gap-3 text-sm">
              <span>
                {user.name} <span className="text-slate-500">({roleConfig[user.role].label})</span>
              </span>
              <button
                className="rounded border border-slate-300 px-3 py-1 hover:bg-slate-100"
                onClick={() => {
                  logout();
                  navigate("/login");
                }}
              >
                Sign out
              </button>
            </div>
          ) : (
            <Link to="/login" className="text-sm underline">
              Back to sign in
            </Link>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-4 py-6">{children}</main>
    </div>
  );
}
