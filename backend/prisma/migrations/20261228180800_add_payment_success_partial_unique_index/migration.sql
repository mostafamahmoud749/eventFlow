-- CreateIndex
CREATE UNIQUE INDEX "Payment_bookingId_success_key" ON "Payment"("bookingId") WHERE ("status" = 'SUCCESS');
