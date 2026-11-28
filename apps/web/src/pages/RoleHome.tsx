import { useQuery } from "@tanstack/react-query";
import { api, describeError } from "../api";
import { Empty, ErrorBox, Loading } from "../components/Notice";
import { roleConfig, type Role } from "../roles";

interface StubResponse {
  items: unknown[];
  scope: { role: Role; districtCode: string | null; centreCode: string | null };
}

// Part 2 screen: proves sign-in and backend authorization work for this role.
// The planned list shows only what the brief gives this role. Nothing here is wired yet.
export function RoleHome({ role }: { role: Role }) {
  const cfg = roleConfig[role];
  const data = useQuery({
    queryKey: ["role-home", role],
    queryFn: () => api.get<StubResponse>(cfg.endpoint),
    retry: false,
  });

  return (
    <div>
      <h1 className="text-xl font-semibold">{cfg.label}</h1>

      {data.isLoading && <Loading />}
      {data.isError && (
        <div className="mt-3">
          <ErrorBox>{describeError(data.error)}</ErrorBox>
        </div>
      )}
      {data.isSuccess && (
        <p className="mt-1 text-sm text-slate-600">
          Connected to <code>{cfg.endpoint}</code>
          {data.data.scope.centreCode && <> | centre {data.data.scope.centreCode}</>}
          {data.data.scope.districtCode && <> | district {data.data.scope.districtCode}</>}
        </p>
      )}

      <h2 className="mt-6 font-medium">Screens planned for this role (not wired yet)</h2>
      <ul className="mt-2 list-disc space-y-1 pl-6 text-slate-700">
        {cfg.planned.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>

      {data.isSuccess && data.data.items.length === 0 && (
        <div className="mt-6">
          <Empty>No items yet.</Empty>
        </div>
      )}
    </div>
  );
}
