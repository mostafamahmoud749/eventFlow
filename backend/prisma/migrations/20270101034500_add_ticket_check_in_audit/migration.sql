-- AlterEnum
ALTER TYPE "BookingEventAction" ADD VALUE 'CHECKED_IN';

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "checkedInById" TEXT;

-- CreateIndex
CREATE INDEX "Ticket_checkedInById_idx" ON "Ticket"("checkedInById");

-- CreateIndex
CREATE INDEX "Ticket_status_idx" ON "Ticket"("status");

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_checkedInById_fkey" FOREIGN KEY ("checkedInById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Enforce ticket check-in state invariant
ALTER TABLE "Ticket"
ADD CONSTRAINT "Ticket_checkin_state_check"
CHECK (
  ("status" = 'USED' AND "checkedInAt" IS NOT NULL)
  OR ("status" = 'VALID' AND "checkedInAt" IS NULL AND "checkedInById" IS NULL)
  OR ("status" = 'CANCELLED')
);
