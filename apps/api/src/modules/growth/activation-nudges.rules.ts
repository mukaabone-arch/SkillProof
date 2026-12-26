import { createHmac, timingSafeEqual } from 'crypto';
import { ActivationNudgeKey, OrgType, OrgVerificationStatus } from '@prisma/client';

/**
 * Activation nudges: one short "next step" email when a new account stops
 * part-way through getting started. Everything here is pure (no database),
 * so the rules can be tested and the admin report can reuse them to count
 * conversions: a nudge counts as converted once its user is no longer stuck.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Only accounts created this recently get nudges; older dormant accounts are left alone. */
export const NUDGE_WINDOW_DAYS = 60;
/** At least this long between two nudges to the same person. */
export const NUDGE_GAP_DAYS = 3;
/** Most nudges one run sends, so a first run after deploy can't flood the mail provider. */
export const NUDGES_PER_RUN = 300;

export type Audience = 'candidate' | 'employer' | 'recruiter';

export interface CandidateFacts {
  kind: 'candidate';
  createdAt: Date;
  skillCount: number;
  /** First assessment attempt or session started, if any. */
  firstStartAt: Date | null;
  /** Any attempt submitted, or any session that reached scoring/review/decision. */
  finishedAny: boolean;
  /** Earliest badge still valid (not revoked, not expired). */
  firstBadgeAt: Date | null;
  applicationCount: number;
  openToStaffing: boolean;
}

export interface OrgFacts {
  kind: 'org';
  orgType: OrgType;
  orgCreatedAt: Date;
  verificationStatus: OrgVerificationStatus;
  jobCount: number;
  firstJobAt: Date | null;
  /** Any job ever made LIVE (now LIVE or CLOSED). */
  hasPublishedJob: boolean;
  unreviewedApplications: number;
  oldestUnreviewedAt: Date | null;
  clientCount: number;
  firstClientAt: Date | null;
  submissionCount: number;
  campaignCount: number;
}

export type Facts = CandidateFacts | OrgFacts;

interface Rule {
  key: ActivationNudgeKey;
  audience: Audience;
  /** Short label for the admin report. */
  step: string;
  /** Still stuck at this step (ignores how long). */
  stuck(f: Facts): boolean;
  /** When the wait for this step started; the nudge is due `waitDays` after it. */
  since(f: Facts): Date | null;
  waitDays: number;
}

const cand = (f: Facts): f is CandidateFacts => f.kind === 'candidate';
const org = (f: Facts): f is OrgFacts => f.kind === 'org';
const verified = (f: OrgFacts) => f.verificationStatus === OrgVerificationStatus.VERIFIED;

/** In funnel order: a person gets the first rule that applies, never a later one first. */
export const RULES: Rule[] = [
  {
    key: ActivationNudgeKey.CANDIDATE_ADD_SKILLS,
    audience: 'candidate',
    step: 'Signed up, no skills added',
    stuck: (f) => cand(f) && f.skillCount === 0 && !f.firstStartAt && !f.firstBadgeAt,
    since: (f) => f.kind === 'candidate' ? f.createdAt : null,
    waitDays: 2,
  },
  {
    key: ActivationNudgeKey.CANDIDATE_FIRST_CHECK,
    audience: 'candidate',
    step: 'Skills added, no skill check started',
    stuck: (f) => cand(f) && f.skillCount > 0 && !f.firstStartAt && !f.firstBadgeAt,
    since: (f) => f.kind === 'candidate' ? f.createdAt : null,
    waitDays: 3,
  },
  {
    key: ActivationNudgeKey.CANDIDATE_FINISH_CHECK,
    audience: 'candidate',
    step: 'Started a skill check, never finished',
    stuck: (f) => cand(f) && !!f.firstStartAt && !f.finishedAny && !f.firstBadgeAt,
    since: (f) => f.kind === 'candidate' ? f.firstStartAt : null,
    waitDays: 1,
  },
  {
    key: ActivationNudgeKey.CANDIDATE_USE_BADGE,
    audience: 'candidate',
    step: 'Has a badge, not applied or open to recruiters',
    stuck: (f) => cand(f) && !!f.firstBadgeAt && f.applicationCount === 0 && !f.openToStaffing,
    since: (f) => f.kind === 'candidate' ? f.firstBadgeAt : null,
    waitDays: 2,
  },
  {
    key: ActivationNudgeKey.ORG_FINISH_SETUP,
    audience: 'employer',
    step: 'Signed up, company setup not finished',
    stuck: (f) => org(f) && f.verificationStatus === OrgVerificationStatus.UNVERIFIED,
    since: (f) => f.kind === 'org' ? f.orgCreatedAt : null,
    waitDays: 1,
  },
  {
    key: ActivationNudgeKey.EMPLOYER_FIRST_JOB,
    audience: 'employer',
    step: 'Verified, no job created',
    stuck: (f) => org(f) && f.orgType === OrgType.EMPLOYER && verified(f) && f.jobCount === 0,
    since: (f) => f.kind === 'org' ? f.orgCreatedAt : null,
    waitDays: 2,
  },
  {
    key: ActivationNudgeKey.EMPLOYER_PUBLISH_JOB,
    audience: 'employer',
    step: 'Job drafted, never published',
    stuck: (f) => org(f) && f.orgType === OrgType.EMPLOYER && verified(f) && f.jobCount > 0 && !f.hasPublishedJob,
    since: (f) => f.kind === 'org' ? f.firstJobAt : null,
    waitDays: 2,
  },
  {
    key: ActivationNudgeKey.EMPLOYER_REVIEW_APPLICANTS,
    audience: 'employer',
    step: 'Applicants waiting 3+ days for review',
    stuck: (f) => org(f) && f.unreviewedApplications > 0,
    since: (f) => f.kind === 'org' ? f.oldestUnreviewedAt : null,
    waitDays: 3,
  },
  {
    key: ActivationNudgeKey.RECRUITER_FIRST_CLIENT,
    audience: 'recruiter',
    step: 'Verified, no client added',
    stuck: (f) => org(f) && f.orgType === OrgType.STAFFING && verified(f) && f.clientCount === 0,
    since: (f) => f.kind === 'org' ? f.orgCreatedAt : null,
    waitDays: 2,
  },
  {
    key: ActivationNudgeKey.RECRUITER_FIRST_CANDIDATE,
    audience: 'recruiter',
    step: 'Client added, no candidate submitted or contacted',
    stuck: (f) => org(f) && f.orgType === OrgType.STAFFING && f.clientCount > 0 && f.submissionCount === 0 && f.campaignCount === 0,
    since: (f) => f.kind === 'org' ? f.firstClientAt : null,
    waitDays: 3,
  },
];

export const RULE_BY_KEY = new Map(RULES.map((r) => [r.key, r]));

/** Which audience an org's nudges are filed under in the report. */
export function orgAudience(f: OrgFacts): Audience {
  return f.orgType === OrgType.STAFFING ? 'recruiter' : 'employer';
}

export function isStuck(key: ActivationNudgeKey, f: Facts): boolean {
  return RULE_BY_KEY.get(key)?.stuck(f) ?? false;
}

/** Stuck at this step, and has been for long enough. */
export function isDue(rule: Rule, f: Facts, now: Date): boolean {
  if (!rule.stuck(f)) return false;
  const since = rule.since(f);
  return !!since && now.getTime() - since.getTime() >= rule.waitDays * DAY_MS;
}

/**
 * The one nudge to send this person now, or null. Picks the earliest step
 * they are stuck at; if that step's nudge already went out, nothing (we
 * don't skip ahead to a step they haven't reached). Respects the gap since
 * their last nudge.
 */
export function pickNudge(
  f: Facts,
  sent: ReadonlySet<ActivationNudgeKey>,
  lastSentAt: Date | null,
  now: Date,
): ActivationNudgeKey | null {
  if (lastSentAt && now.getTime() - lastSentAt.getTime() < NUDGE_GAP_DAYS * DAY_MS) return null;
  const rules = RULES.filter((r) => r.stuck(f));
  // Review-applicants runs alongside the setup steps, not after them.
  const first = rules.find((r) => r.key !== ActivationNudgeKey.EMPLOYER_REVIEW_APPLICANTS) ?? rules[0];
  const candidates = [first, rules.find((r) => r.key === ActivationNudgeKey.EMPLOYER_REVIEW_APPLICANTS)].filter(
    (r): r is Rule => !!r,
  );
  for (const r of candidates) {
    if (!sent.has(r.key) && isDue(r, f, now)) return r.key;
  }
  return null;
}

// ---------- Email content ----------

export interface NudgeContent {
  subject: string;
  /** Paragraphs of plain text (escaped when rendered). */
  paragraphs: string[];
  cta: { label: string; path: string };
}

export function nudgeContent(key: ActivationNudgeKey, firstName: string | null, f?: Facts): NudgeContent {
  const hi = `Hi ${firstName ?? 'there'},`;
  switch (key) {
    case ActivationNudgeKey.CANDIDATE_ADD_SKILLS:
      return {
        subject: 'Add your AI skills so employers can find you',
        paragraphs: [
          hi,
          'Your MyAmbii account is ready, but your profile has no skills yet. Employers search by skill, so right now they can’t find you.',
          'Add the skills you work with, and MyAmbii will suggest the skill checks that match them.',
        ],
        cta: { label: 'Add my skills', path: '/profile' },
      };
    case ActivationNudgeKey.CANDIDATE_FIRST_CHECK:
      return {
        subject: 'Turn your skills into proof employers trust',
        paragraphs: [
          hi,
          'You’ve added your skills. The next step is a skill check: a short assessment that turns a skill on your profile into a verified badge.',
          'Employers see verified skills first, and job matches are ranked on them.',
        ],
        cta: { label: 'Take a skill check', path: '/assessments' },
      };
    case ActivationNudgeKey.CANDIDATE_FINISH_CHECK:
      return {
        subject: 'Your skill check is waiting',
        paragraphs: [
          hi,
          'You started a skill check on MyAmbii but didn’t finish it. Finishing it is what earns the verified badge employers look for.',
          'Pick a quiet moment and start again from your assessments page.',
        ],
        cta: { label: 'Go to my assessments', path: '/assessments' },
      };
    case ActivationNudgeKey.CANDIDATE_USE_BADGE:
      return {
        subject: 'Your verified badge is ready to work for you',
        paragraphs: [
          hi,
          'Congratulations on your verified badge. Now put it to use: see the jobs that match your verified skills and apply.',
          'You can also turn on Open to recruiters, so recruiters with matching roles can contact you. Your details stay hidden until you say you’re interested.',
        ],
        cta: { label: 'See my job matches', path: '/jobs?tab=matched' },
      };
    case ActivationNudgeKey.ORG_FINISH_SETUP:
      return {
        subject: 'Finish setting up your company on MyAmbii',
        paragraphs: [
          hi,
          'Your MyAmbii account is created, but your company details aren’t complete yet. Once they are, your company goes to MyAmbii for verification.',
          'Verified companies can post jobs, search verified AI talent and contact candidates.',
        ],
        cta: { label: 'Finish setup', path: '/employer/setup' },
      };
    case ActivationNudgeKey.EMPLOYER_FIRST_JOB:
      return {
        subject: 'Post your first AI role and see verified matches',
        paragraphs: [
          hi,
          'Your company is verified on MyAmbii. Post your first job and we’ll rank candidates by their verified skills, not by keywords on a CV.',
          'Already have the job description? You can import it and edit the skills before you publish.',
        ],
        cta: { label: 'Post a job', path: '/employer/jobs' },
      };
    case ActivationNudgeKey.EMPLOYER_PUBLISH_JOB:
      return {
        subject: 'Your job is still a draft',
        paragraphs: [
          hi,
          'You’ve drafted a job on MyAmbii but haven’t published it yet. Candidates can only see and apply to published jobs.',
          'Check the skills and levels, then publish it to start receiving verified applicants.',
        ],
        cta: { label: 'Review my jobs', path: '/employer/jobs' },
      };
    case ActivationNudgeKey.EMPLOYER_REVIEW_APPLICANTS: {
      const n = f && f.kind === 'org' ? f.unreviewedApplications : 0;
      return {
        subject: n > 1 ? `${n} applicants are waiting for your review` : 'An applicant is waiting for your review',
        paragraphs: [
          hi,
          n > 1
            ? `${n} candidates have applied to your jobs on MyAmbii and haven’t heard back yet.`
            : 'A candidate has applied to your job on MyAmbii and hasn’t heard back yet.',
          'Their verified skills are on each application. Shortlist or decline in one click, and good candidates won’t go elsewhere while they wait.',
        ],
        cta: { label: 'Review applicants', path: '/employer/applicants' },
      };
    }
    case ActivationNudgeKey.RECRUITER_FIRST_CLIENT:
      return {
        subject: 'Add your first client to start submitting candidates',
        paragraphs: [
          hi,
          'Your agency is verified on MyAmbii. Add the clients you recruit for, so you can post roles for them and submit verified candidates.',
          'Each candidate approves a submission before it goes to the client, so every submission is one you can stand behind.',
        ],
        cta: { label: 'Add a client', path: '/employer/clients' },
      };
    case ActivationNudgeKey.RECRUITER_FIRST_CANDIDATE:
      return {
        subject: 'Find verified candidates for your client',
        paragraphs: [
          hi,
          'You’ve added a client on MyAmbii. Now find candidates whose AI skills are verified, and submit them with one link your client can check.',
          'Short on time? AI sourcing finds matching candidates for a role and drafts the outreach for you to approve.',
        ],
        cta: { label: 'Find candidates', path: '/employer/talent' },
      };
  }
}

// ---------- One-click opt-out ----------

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not set');
  return s;
}

export function tipsUnsubscribeToken(userId: string): string {
  return createHmac('sha256', secret()).update(`product-emails-unsubscribe:${userId}`).digest('base64url');
}

export function verifyTipsUnsubscribeToken(userId: string, token: string): boolean {
  if (!userId || !token) return false;
  const expected = Buffer.from(tipsUnsubscribeToken(userId));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
