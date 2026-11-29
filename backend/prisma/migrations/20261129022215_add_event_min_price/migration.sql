/*
  Warnings:

  - Added the required column `minPrice` to the `Event` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "minPrice" DECIMAL(10,2) NOT NULL;

-- CreateIndex
CREATE INDEX "Event_status_minPrice_idx" ON "Event"("status", "minPrice");
