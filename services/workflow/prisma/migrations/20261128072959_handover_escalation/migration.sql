-- AlterTable
ALTER TABLE "batches" ADD COLUMN     "stageEnteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "onLeave" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "handover_records" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "fromOfficerId" TEXT NOT NULL,
    "toOfficerId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "initiatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "handover_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "escalations" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "stageKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "escalations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "handover_records_batchId_idx" ON "handover_records"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "escalations_batchId_stageKey_kind_key" ON "escalations"("batchId", "stageKey", "kind");

-- The time a batch entered its current stage is set by the database whenever the status changes.
CREATE FUNCTION touch_stage_entered() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW."stageEnteredAt" = now();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER batches_stage_entered
  BEFORE UPDATE ON batches
  FOR EACH ROW EXECUTE FUNCTION touch_stage_entered();

-- The time a batch entered its current stage is set by the database whenever the status changes.
CREATE FUNCTION touch_stage_entered() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW."stageEnteredAt" = now();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER batches_stage_entered
  BEFORE UPDATE ON batches
  FOR EACH ROW EXECUTE FUNCTION touch_stage_entered();
