-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "serviceFee" DECIMAL(10,2) NOT NULL,
ADD COLUMN     "subtotal" DECIMAL(10,2) NOT NULL;

-- Clean up any previously seeded orphaned non-available seats without a backing booking
UPDATE "Seat"
SET "status" = 'AVAILABLE'
WHERE "status" <> 'AVAILABLE' AND "currentBookingId" IS NULL;

-- Enforce booking financial breakdown invariant
ALTER TABLE "Booking"
ADD CONSTRAINT "Booking_amounts_check"
CHECK ("subtotal" >= 0 AND "serviceFee" >= 0 AND "totalPrice" = "subtotal" + "serviceFee");

-- Enforce seat status & booking ownership invariant
ALTER TABLE "Seat"
ADD CONSTRAINT "Seat_status_booking_check"
CHECK (
  ("status" = 'AVAILABLE' AND "currentBookingId" IS NULL)
  OR ("status" IN ('HELD', 'BOOKED') AND "currentBookingId" IS NOT NULL)
);
