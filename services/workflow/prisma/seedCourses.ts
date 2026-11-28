// Demo courses. Safe to run repeatedly: rule version 1 is created only once per course.
import "dotenv/config";
import { criteriaHash } from "../src/domain/qualification";
import { PrismaClient } from "../src/generated/client";

const prisma = new PrismaClient();

const courses = [
  { code: "WEB-101", name: "Web Development Fundamentals", rule: { minAttendance: 75, minMarks: 40, practicalMinMarks: null } },
  { code: "ELE-201", name: "Electrician Practical", rule: { minAttendance: 75, minMarks: 40, practicalMinMarks: 50 } },
];

async function main() {
  for (const c of courses) {
    const course = await prisma.course.upsert({ where: { code: c.code }, update: { name: c.name }, create: { code: c.code, name: c.name } });
    const existing = await prisma.courseRuleVersion.count({ where: { courseId: course.id } });
    if (existing === 0) {
      await prisma.courseRuleVersion.create({
        data: { courseId: course.id, version: 1, ...c.rule, criteriaHash: criteriaHash(c.rule), createdById: "seed" },
      });
    }
  }
  console.log(`Seeded ${courses.length} demo courses`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
