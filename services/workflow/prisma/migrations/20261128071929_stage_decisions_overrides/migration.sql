-- CreateTable
CREATE TABLE "stage_decisions" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stage_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_overrides" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stage_decisions_batchId_stage_round_key" ON "stage_decisions"("batchId", "stage", "round");

-- CreateIndex
CREATE UNIQUE INDEX "candidate_overrides_candidateId_key" ON "candidate_overrides"("candidateId");

-- CreateIndex
CREATE INDEX "candidate_overrides_batchId_idx" ON "candidate_overrides"("batchId");

-- AddForeignKey
ALTER TABLE "stage_decisions" ADD CONSTRAINT "stage_decisions_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_overrides" ADD CONSTRAINT "candidate_overrides_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "batch_candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TRIGGER stage_decisions_immutable
  BEFORE UPDATE OR DELETE ON stage_decisions
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
