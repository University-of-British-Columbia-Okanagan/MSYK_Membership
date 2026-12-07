-- CreateIndex
CREATE INDEX "EquipmentBooking_slotId_idx" ON "EquipmentBooking"("slotId");

-- CreateIndex
CREATE INDEX "EquipmentBooking_userId_idx" ON "EquipmentBooking"("userId");

-- CreateIndex
CREATE INDEX "EquipmentBooking_equipmentId_idx" ON "EquipmentBooking"("equipmentId");

-- CreateIndex
CREATE INDEX "EquipmentSlot_equipmentId_startTime_idx" ON "EquipmentSlot"("equipmentId", "startTime");

-- CreateIndex
CREATE INDEX "EquipmentSlot_workshopOccurrenceId_idx" ON "EquipmentSlot"("workshopOccurrenceId");

-- CreateIndex
CREATE INDEX "UserMembership_userId_idx" ON "UserMembership"("userId");

-- CreateIndex
CREATE INDEX "UserMembership_membershipPlanId_idx" ON "UserMembership"("membershipPlanId");

-- CreateIndex
CREATE INDEX "UserWorkshop_workshopId_idx" ON "UserWorkshop"("workshopId");

-- CreateIndex
CREATE INDEX "UserWorkshop_occurrenceId_idx" ON "UserWorkshop"("occurrenceId");

-- CreateIndex
CREATE INDEX "WorkshopOccurrence_workshopId_startDate_idx" ON "WorkshopOccurrence"("workshopId", "startDate");

-- CreateIndex
CREATE INDEX "WorkshopOccurrence_status_idx" ON "WorkshopOccurrence"("status");
