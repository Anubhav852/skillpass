import { Navigate, Route, Routes } from "react-router-dom";
import type { ReactNode } from "react";
import { useAuth } from "./auth";
import { ErrorBox, Loading } from "./components/Notice";
import { Layout } from "./components/Layout";
import { Login } from "./pages/Login";
import { Partner } from "./pages/Partner";
import { RoleHome } from "./pages/RoleHome";
import { Verify } from "./pages/Verify";
import { roleConfig, type Role } from "./roles";

// Screen-level guard. The backend enforces the same rule, this only gives a friendly message.
function RoleRoute({ role }: { role: Role }) {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== role) return <ErrorBox>You do not have permission to open this page.</ErrorBox>;
  return <RoleHome role={role} />;
}

function Home() {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  return <Navigate to={user ? roleConfig[user.role].path : "/login"} replace />;
}

function Page({ children }: { children: ReactNode }) {
  return <Layout>{children}</Layout>;
}

export function App() {
  return (
    <Page>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<Login />} />
        {(Object.keys(roleConfig) as Role[]).map((role) => (
          <Route key={role} path={roleConfig[role].path} element={<RoleRoute role={role} />} />
        ))}
        <Route path="/verify" element={<Verify />} />
        <Route path="/partner" element={<Partner />} />
        <Route path="*" element={<ErrorBox>Page not found.</ErrorBox>} />
      </Routes>
    </Page>
  );
}
