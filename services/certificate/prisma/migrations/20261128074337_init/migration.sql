-- CreateEnum
CREATE TYPE "CertificateStatus" AS ENUM ('VALID', 'CANCELLED', 'REPLACED');

-- CreateTable
CREATE TABLE "certificate_events" (
    "seq" SERIAL NOT NULL,
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "aggregateVersion" INTEGER NOT NULL,
    "sourceEventId" TEXT,
    "correlationId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "certificate_events_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "certificates" (
    "id" TEXT NOT NULL,
    "certificateNumber" TEXT NOT NULL,
    "verificationId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "candidateName" TEXT NOT NULL,
    "candidatePhone" TEXT NOT NULL,
    "courseCode" TEXT NOT NULL,
    "courseName" TEXT NOT NULL,
    "ruleVersion" INTEGER NOT NULL,
    "centreCode" TEXT NOT NULL,
    "districtCode" TEXT NOT NULL,
    "criteriaHash" TEXT NOT NULL,
    "qualifiedByRule" BOOLEAN NOT NULL,
    "overridden" BOOLEAN NOT NULL,
    "status" "CertificateStatus" NOT NULL DEFAULT 'VALID',
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "statusChangedAt" TIMESTAMP(3),
    "statusReason" TEXT,
    "replacedById" TEXT,
    "replacesId" TEXT,
    "version" INTEGER NOT NULL,
    "lastLedgerSeq" INTEGER NOT NULL,

    CONSTRAINT "certificates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "certificate_files" (
    "certificateId" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "certificate_files_pkey" PRIMARY KEY ("certificateId")
);

-- CreateTable
CREATE TABLE "processed_events" (
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "dead_letters" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dead_letters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "eventType" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "aggregateVersion" INTEGER NOT NULL,
    "correlationId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "certificate_events_id_key" ON "certificate_events"("id");

-- CreateIndex
CREATE UNIQUE INDEX "certificate_events_dedupeKey_key" ON "certificate_events"("dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "certificate_events_aggregateId_aggregateVersion_key" ON "certificate_events"("aggregateId", "aggregateVersion");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_certificateNumber_key" ON "certificates"("certificateNumber");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_verificationId_key" ON "certificates"("verificationId");

-- CreateIndex
CREATE INDEX "certificates_candidatePhone_idx" ON "certificates"("candidatePhone");

-- CreateIndex
CREATE INDEX "certificates_batchId_idx" ON "certificates"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_batchId_candidateId_generation_key" ON "certificates"("batchId", "candidateId", "generation");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_seq_key" ON "outbox_events"("seq");

-- CreateIndex
CREATE INDEX "outbox_events_publishedAt_seq_idx" ON "outbox_events"("publishedAt", "seq");

-- The ledger can never be changed or emptied.
CREATE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER certificate_events_immutable
  BEFORE UPDATE OR DELETE ON certificate_events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TRIGGER certificate_events_no_truncate
  BEFORE TRUNCATE ON certificate_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- At most one currently valid certificate for the same person and course.
CREATE UNIQUE INDEX certificates_one_valid_per_person_course
  ON certificates ("candidatePhone", "courseCode")
  WHERE status = 'VALID';
