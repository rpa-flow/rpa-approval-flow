CREATE TABLE "ContractPayment" (
    "month" VARCHAR(7) PRIMARY KEY CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    "amount" DECIMAL(12,2) NOT NULL CHECK ("amount" > 0),
    "paidAt" DATE,
    "paidBy" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
