/*
  Warnings:

  - A unique constraint covering the columns `[seq]` on the table `outbox_events` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "seq" SERIAL NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_seq_key" ON "outbox_events"("seq");
