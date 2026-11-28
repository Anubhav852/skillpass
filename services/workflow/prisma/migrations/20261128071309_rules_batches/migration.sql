-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'DISTRICT_REVIEW', 'QUALITY_REVIEW', 'STATE_REVIEW', 'RETURNED', 'REJECTED', 'APPROVED', 'ISSUING', 'ISSUED');

-- CreateTable
CREATE TABLE "courses" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_rule_versions" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "minAttendance" DOUBLE PRECISION NOT NULL,
    "minMarks" DOUBLE PRECISION NOT NULL,
    "practicalMinMarks" DOUBLE PRECISION,
    "criteriaHash" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_rule_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "batches" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "ruleVersionId" TEXT NOT NULL,
    "centreCode" TEXT NOT NULL,
    "districtCode" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "status" "BatchStatus" NOT NULL DEFAULT 'DRAFT',
    "candidateCount" INTEGER NOT NULL,
    "qualifyingCount" INTEGER NOT NULL,
    "sourceFilename" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "batch_candidates" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "attendance" DOUBLE PRECISION NOT NULL,
    "marks" DOUBLE PRECISION NOT NULL,
    "practicalMarks" DOUBLE PRECISION,

    CONSTRAINT "batch_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qualification_results" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "ruleVersionId" TEXT NOT NULL,
    "criteriaHash" TEXT NOT NULL,
    "qualifies" BOOLEAN NOT NULL,
    "checks" JSONB NOT NULL,
    "reasons" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qualification_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT,
    "actorRole" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "reason" TEXT,
    "oldState" TEXT,
    "newState" TEXT,
    "ruleVersionId" TEXT,
    "correlationId" TEXT NOT NULL,
    "data" JSONB,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "courses_code_key" ON "courses"("code");

-- CreateIndex
CREATE UNIQUE INDEX "course_rule_versions_courseId_version_key" ON "course_rule_versions"("courseId", "version");

-- CreateIndex
CREATE INDEX "batches_centreCode_idx" ON "batches"("centreCode");

-- CreateIndex
CREATE INDEX "batches_districtCode_status_idx" ON "batches"("districtCode", "status");

-- CreateIndex
CREATE UNIQUE INDEX "batch_candidates_batchId_phone_key" ON "batch_candidates"("batchId", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "qualification_results_candidateId_key" ON "qualification_results"("candidateId");

-- CreateIndex
CREATE INDEX "audit_events_targetType_targetId_idx" ON "audit_events"("targetType", "targetId");

-- AddForeignKey
ALTER TABLE "course_rule_versions" ADD CONSTRAINT "course_rule_versions_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_ruleVersionId_fkey" FOREIGN KEY ("ruleVersionId") REFERENCES "course_rule_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batch_candidates" ADD CONSTRAINT "batch_candidates_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qualification_results" ADD CONSTRAINT "qualification_results_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "batch_candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qualification_results" ADD CONSTRAINT "qualification_results_ruleVersionId_fkey" FOREIGN KEY ("ruleVersionId") REFERENCES "course_rule_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Immutability enforced by the database, not only by the API.
CREATE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed (immutable or append-only table)', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TRIGGER rule_versions_immutable
  BEFORE UPDATE OR DELETE ON course_rule_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
