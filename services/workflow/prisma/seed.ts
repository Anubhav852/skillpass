// Demo seed data. Every name, email and phone number below is fictional.
import bcrypt from "bcryptjs";
import "dotenv/config";
import { PrismaClient, type Role } from "../src/generated/client";

const prisma = new PrismaClient();

interface SeedUser {
  email: string;
  name: string;
  role: Role;
  districtCode?: string;
  centreCode?: string;
  phone?: string;
}

const users: SeedUser[] = [
  { email: "centre.tsr01@example.test", name: "Centre TSR-01 Coordinator", role: "CENTRE", centreCode: "TSR-01", districtCode: "THR" },
  { email: "centre.ekm01@example.test", name: "Centre EKM-01 Coordinator", role: "CENTRE", centreCode: "EKM-01", districtCode: "EKM" },
  { email: "officer1.thr@example.test", name: "District Officer 1 (Thrissur)", role: "DISTRICT_OFFICER", districtCode: "THR" },
  { email: "officer2.thr@example.test", name: "District Officer 2 (Thrissur)", role: "DISTRICT_OFFICER", districtCode: "THR" },
  { email: "officer3.thr@example.test", name: "District Officer 3 (Thrissur)", role: "DISTRICT_OFFICER", districtCode: "THR" },
  { email: "officer1.ekm@example.test", name: "District Officer 1 (Ernakulam)", role: "DISTRICT_OFFICER", districtCode: "EKM" },
  { email: "officer2.ekm@example.test", name: "District Officer 2 (Ernakulam)", role: "DISTRICT_OFFICER", districtCode: "EKM" },
  { email: "quality1@example.test", name: "Quality Reviewer 1", role: "QUALITY" },
  { email: "state1@example.test", name: "State Office Admin 1", role: "STATE" },
  { email: "candidate1@example.test", name: "Demo Candidate 1", role: "CANDIDATE", phone: "+910000000001" },
  { email: "candidate2@example.test", name: "Demo Candidate 2", role: "CANDIDATE", phone: "+910000000002" },
  { email: "candidate3@example.test", name: "Demo Candidate 3", role: "CANDIDATE", phone: "+910000000003" },
];

async function main() {
  const passwordHash = await bcrypt.hash(process.env.DEMO_PASSWORD ?? "demo-password", 10);
  for (const u of users) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: { name: u.name, role: u.role, districtCode: u.districtCode, centreCode: u.centreCode, phone: u.phone, passwordHash },
      create: { ...u, passwordHash },
    });
  }
  console.log(`Seeded ${users.length} demo users`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
