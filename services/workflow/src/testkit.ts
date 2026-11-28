// Shared helpers for integration tests (excluded from the production build).
import request from "supertest";
import { expect } from "vitest";
import { createApp } from "./app";

export const app = createApp();
export const auth = (t: string) => ({ authorization: `Bearer ${t}` });
export const HEADER = "name,phone,attendance_percent,marks";

export function csv(rows: number): string {
  const lines = [HEADER];
  for (let i = 0; i < rows; i++) lines.push(`Candidate ${i},+91${9000000000 + i},90,70`);
  return lines.join("\n");
}

export interface Actors {
  tsr: string;
  ekm: string;
  state: string;
  quality: string;
  candidate: string;
  thr: string[]; // three Thrissur officers
}

export interface DemoUser {
  id: string;
  role: string;
  centreCode: string | null;
  districtCode: string | null;
}

export async function loginAs(user: DemoUser): Promise<string> {
  const res = await request(app).post("/auth/demo-login").send({ userId: user.id });
  expect(res.status).toBe(200);
  return res.body.token;
}

export async function loadActors(): Promise<Actors> {
  const res = await request(app).get("/auth/demo-users");
  const users: DemoUser[] = res.body.users;
  return {
    tsr: await loginAs(users.find((u) => u.centreCode === "TSR-01")!),
    ekm: await loginAs(users.find((u) => u.centreCode === "EKM-01")!),
    state: await loginAs(users.find((u) => u.role === "STATE")!),
    quality: await loginAs(users.find((u) => u.role === "QUALITY")!),
    candidate: await loginAs(users.find((u) => u.role === "CANDIDATE")!),
    thr: await Promise.all(users.filter((u) => u.role === "DISTRICT_OFFICER" && u.districtCode === "THR").map(loginAs)),
  };
}

export async function newBatch(a: Actors, csvText = csv(3), token = a.tsr): Promise<string> {
  const code = `S${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  const course = await request(app)
    .post("/state/courses")
    .set(auth(a.state))
    .send({ code, name: `Stage ${code}`, rule: { minAttendance: 75, minMarks: 40, practicalMinMarks: null } });
  const up = await request(app)
    .post("/centre/batches")
    .set(auth(token))
    .field("courseId", course.body.course.id)
    .attach("file", Buffer.from(csvText), "batch.csv");
  expect(up.status).toBe(201);
  return up.body.batch.id;
}

export const submit = (token: string, id: string) => request(app).post(`/centre/batches/${id}/submit`).set(auth(token));
export const districtDecide = (token: string, id: string, decision: string, reason?: string) =>
  request(app).post(`/district/batches/${id}/decision`).set(auth(token)).send({ decision, reason });
export const qualityDecide = (token: string, id: string, decision: string, reason?: string) =>
  request(app).post(`/quality/batches/${id}/decision`).set(auth(token)).send({ decision, reason });
export const stateDecide = (token: string, id: string, decision: string, reason?: string) =>
  request(app).post(`/state/batches/${id}/decision`).set(auth(token)).send({ decision, reason });

// Takes a new batch through submit and two district approvals.
export async function toDistrictApproved(a: Actors, csvText?: string): Promise<string> {
  const id = await newBatch(a, csvText);
  expect((await submit(a.tsr, id)).status).toBe(200);
  await districtDecide(a.thr[0], id, "APPROVE");
  const res = await districtDecide(a.thr[1], id, "APPROVE");
  expect(res.status).toBe(200);
  return id;
}
