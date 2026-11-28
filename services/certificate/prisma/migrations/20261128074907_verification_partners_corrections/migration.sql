-- CreateTable
CREATE TABLE "partner_keys" (
    "id" TEXT NOT NULL,
    "partnerName" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "rateLimitPerMinute" INTEGER NOT NULL DEFAULT 5000,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotatedAt" TIMESTAMP(3),

    CONSTRAINT "partner_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_checks" (
    "partnerId" TEXT NOT NULL,
    "certificateId" TEXT NOT NULL,
    "firstCheckedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastCheckedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "partner_checks_pkey" PRIMARY KEY ("partnerId","certificateId")
);

-- CreateTable
CREATE TABLE "rate_counters" (
    "key" TEXT NOT NULL,
    "windowStart" BIGINT NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "rate_counters_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateTable
CREATE TABLE "correction_requests" (
    "id" TEXT NOT NULL,
    "certificateId" TEXT NOT NULL,
    "requesterPhone" TEXT NOT NULL,
    "newName" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decisionReason" TEXT,
    "decidedAt" TIMESTAMP(3),
    "replacementId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "correction_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "partner_keys_keyHash_key" ON "partner_keys"("keyHash");

-- CreateIndex
CREATE INDEX "partner_checks_certificateId_idx" ON "partner_checks"("certificateId");

-- CreateIndex
CREATE INDEX "correction_requests_certificateId_idx" ON "correction_requests"("certificateId");

-- CreateIndex
CREATE INDEX "correction_requests_requesterPhone_idx" ON "correction_requests"("requesterPhone");

-- AddForeignKey
ALTER TABLE "partner_checks" ADD CONSTRAINT "partner_checks_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "partner_keys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One open correction request per certificate.
CREATE UNIQUE INDEX correction_one_pending ON correction_requests ("certificateId") WHERE status = 'PENDING';
