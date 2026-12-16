CREATE TABLE "ApprovalGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ApprovalGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ApprovalGroupMember" (
    "groupId" TEXT NOT NULL,
    "managerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ApprovalGroupMember_pkey" PRIMARY KEY ("groupId", "managerId")
);

CREATE TABLE "ApprovalGroupAudit" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "beforeData" JSONB,
    "afterData" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ApprovalGroupAudit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ApprovalWorkflowStepGroup" (
    "stepId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    CONSTRAINT "ApprovalWorkflowStepGroup_pkey" PRIMARY KEY ("stepId", "groupId")
);

CREATE UNIQUE INDEX "ApprovalGroup_name_key" ON "ApprovalGroup"("name");
CREATE INDEX "ApprovalGroup_active_name_idx" ON "ApprovalGroup"("active", "name");
CREATE INDEX "ApprovalGroupMember_managerId_idx" ON "ApprovalGroupMember"("managerId");
CREATE INDEX "ApprovalGroupAudit_groupId_createdAt_idx" ON "ApprovalGroupAudit"("groupId", "createdAt");
CREATE INDEX "ApprovalWorkflowStepGroup_groupId_idx" ON "ApprovalWorkflowStepGroup"("groupId");

ALTER TABLE "ApprovalGroupMember" ADD CONSTRAINT "ApprovalGroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ApprovalGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalGroupMember" ADD CONSTRAINT "ApprovalGroupMember_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "Manager"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalGroupAudit" ADD CONSTRAINT "ApprovalGroupAudit_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ApprovalGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalWorkflowStepGroup" ADD CONSTRAINT "ApprovalWorkflowStepGroup_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "ApprovalWorkflowStep"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalWorkflowStepGroup" ADD CONSTRAINT "ApprovalWorkflowStepGroup_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ApprovalGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "InvoiceWorkflowTask" ADD COLUMN "assignmentGroupId" TEXT;
ALTER TABLE "InvoiceWorkflowTask" ADD COLUMN "assignmentGroupName" TEXT;
ALTER TABLE "InvoiceWorkflowTask" ADD COLUMN "revokedAt" TIMESTAMP(3);
CREATE INDEX "InvoiceWorkflowTask_assignmentGroupId_completedAt_idx" ON "InvoiceWorkflowTask"("assignmentGroupId", "completedAt");
ALTER TABLE "InvoiceWorkflowTask" ADD CONSTRAINT "InvoiceWorkflowTask_assignmentGroupId_fkey" FOREIGN KEY ("assignmentGroupId") REFERENCES "ApprovalGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

