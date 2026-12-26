-- Activation nudges: "next step" emails for new accounts that stopped part-way.
ALTER TYPE "NotificationType" ADD VALUE 'ACTIVATION_NUDGE';

ALTER TABLE "User" ADD COLUMN "productEmailsOptOutAt" TIMESTAMP(3);

CREATE TYPE "ActivationNudgeKey" AS ENUM (
  'CANDIDATE_ADD_SKILLS',
  'CANDIDATE_FIRST_CHECK',
  'CANDIDATE_FINISH_CHECK',
  'CANDIDATE_USE_BADGE',
  'ORG_FINISH_SETUP',
  'EMPLOYER_FIRST_JOB',
  'EMPLOYER_PUBLISH_JOB',
  'EMPLOYER_REVIEW_APPLICANTS',
  'RECRUITER_FIRST_CLIENT',
  'RECRUITER_FIRST_CANDIDATE'
);

CREATE TABLE "ActivationNudge" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" "ActivationNudgeKey" NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivationNudge_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ActivationNudge_userId_key_key" ON "ActivationNudge"("userId", "key");
CREATE INDEX "ActivationNudge_sentAt_idx" ON "ActivationNudge"("sentAt");

ALTER TABLE "ActivationNudge" ADD CONSTRAINT "ActivationNudge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
