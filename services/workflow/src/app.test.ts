import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app";

// These tests use the local dev database. Run `npm run db:seed -w @skillpass/workflow` first.
const app = createApp();
const users: Record<string, string> = {};

async function tokenFor(role: string, index = 0): Promise<string> {
  const login = await request(app).post("/auth/demo-login").send({ userId: users[`${role}:${index}`] });
  expect(login.status).toBe(200);
  return login.body.token;
}

beforeAll(async () => {
  const res = await request(app).get("/auth/demo-users");
  const seen: Record<string, number> = {};
  for (const u of res.body.users) {
    const i = seen[u.role] ?? 0;
    users[`${u.role}:${i}`] = u.id;
    seen[u.role] = i + 1;
  }
});

describe("workflow service basics", () => {
  it("reports health", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.service).toBe("workflow");
  });

  it("lists demo users without password hashes", async () => {
    const res = await request(app).get("/auth/demo-users");
    expect(res.status).toBe(200);
    expect(res.body.users.length).toBeGreaterThan(5);
    expect(JSON.stringify(res.body)).not.toContain("passwordHash");
  });

  it("rejects a request with no token (401)", async () => {
    const res = await request(app).get("/district/queue");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("rejects an invalid login body (400)", async () => {
    const res = await request(app).post("/auth/demo-login").send({ userId: "nope" });
    expect(res.status).toBe(400);
  });

  it("lets a district officer reach their own queue only", async () => {
    const token = await tokenFor("DISTRICT_OFFICER");
    const own = await request(app).get("/district/queue").set("authorization", `Bearer ${token}`);
    expect(own.status).toBe(200);
    expect(own.body.scope.districtCode).toBeTruthy();

    const other = await request(app).get("/centre/batches").set("authorization", `Bearer ${token}`);
    expect(other.status).toBe(403);
    expect(other.body.error.code).toBe("FORBIDDEN");
  });

  it("blocks every role from every other role's endpoint", async () => {
    const endpoints: Record<string, string> = {
      CENTRE: "/centre/batches",
      DISTRICT_OFFICER: "/district/queue",
      QUALITY: "/quality/queue",
      STATE: "/state/overview",
      CANDIDATE: "/candidate/certificates",
    };
    for (const [role] of Object.entries(endpoints)) {
      const token = await tokenFor(role);
      for (const [otherRole, path] of Object.entries(endpoints)) {
        const res = await request(app).get(path).set("authorization", `Bearer ${token}`);
        expect(res.status, `${role} -> ${path}`).toBe(role === otherRole ? 200 : 403);
      }
    }
  });
});
