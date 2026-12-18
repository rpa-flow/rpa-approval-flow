CREATE TABLE "MobileSubscription" (
    "id" TEXT PRIMARY KEY,
    "managerId" TEXT NOT NULL REFERENCES "Manager"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "MobileSubscription_managerId_idx" ON "MobileSubscription"("managerId");
ALTER TABLE "InvoiceWorkflowTask" ADD COLUMN "pushPending" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "InvoiceWorkflowTask_pushPending_assignedAt_idx" ON "InvoiceWorkflowTask"("pushPending", "assignedAt");
