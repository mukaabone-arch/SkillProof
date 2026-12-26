import { ActivationNudgeKey as K, OrgType, OrgVerificationStatus } from '@prisma/client';
import {
  CandidateFacts,
  DAY_MS,
  OrgFacts,
  RULES,
  nudgeContent,
  pickNudge,
  tipsUnsubscribeToken,
  verifyTipsUnsubscribeToken,
} from './activation-nudges.rules';

const now = new Date('2026-12-27T05:00:00Z');
const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);

const candidate = (over: Partial<CandidateFacts> = {}): CandidateFacts => ({
  kind: 'candidate',
  createdAt: ago(10),
  skillCount: 0,
  firstStartAt: null,
  finishedAny: false,
  firstBadgeAt: null,
  applicationCount: 0,
  openToStaffing: false,
  ...over,
});

const org = (over: Partial<OrgFacts> = {}): OrgFacts => ({
  kind: 'org',
  orgType: OrgType.EMPLOYER,
  orgCreatedAt: ago(10),
  verificationStatus: OrgVerificationStatus.VERIFIED,
  jobCount: 0,
  firstJobAt: null,
  hasPublishedJob: false,
  unreviewedApplications: 0,
  oldestUnreviewedAt: null,
  clientCount: 0,
  firstClientAt: null,
  submissionCount: 0,
  campaignCount: 0,
  ...over,
});

const none = new Set<K>();

describe('activation nudge rules', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret';
  });

  it('walks a candidate through the funnel in order', () => {
    expect(pickNudge(candidate(), none, null, now)).toBe(K.CANDIDATE_ADD_SKILLS);
    expect(pickNudge(candidate({ skillCount: 2 }), none, null, now)).toBe(K.CANDIDATE_FIRST_CHECK);
    expect(pickNudge(candidate({ skillCount: 2, firstStartAt: ago(2) }), none, null, now)).toBe(K.CANDIDATE_FINISH_CHECK);
    expect(pickNudge(candidate({ skillCount: 2, firstStartAt: ago(5), finishedAny: true, firstBadgeAt: ago(3) }), none, null, now)).toBe(
      K.CANDIDATE_USE_BADGE,
    );
  });

  it('waits before nudging', () => {
    expect(pickNudge(candidate({ createdAt: ago(1) }), none, null, now)).toBeNull();
    expect(pickNudge(candidate({ skillCount: 1, firstStartAt: new Date(now.getTime() - 3600_000) }), none, null, now)).toBeNull();
  });

  it('sends nothing to someone who is done', () => {
    expect(pickNudge(candidate({ skillCount: 2, firstStartAt: ago(5), finishedAny: true, firstBadgeAt: ago(3), applicationCount: 1 }), none, null, now)).toBeNull();
    expect(pickNudge(candidate({ skillCount: 2, firstStartAt: ago(5), finishedAny: true, firstBadgeAt: ago(3), openToStaffing: true }), none, null, now)).toBeNull();
  });

  it('never repeats a step or skips ahead past one already sent', () => {
    expect(pickNudge(candidate(), new Set([K.CANDIDATE_ADD_SKILLS]), ago(10), now)).toBeNull();
  });

  it('keeps the gap between nudges', () => {
    expect(pickNudge(candidate({ skillCount: 1 }), new Set([K.CANDIDATE_ADD_SKILLS]), ago(2), now)).toBeNull();
    expect(pickNudge(candidate({ skillCount: 1 }), new Set([K.CANDIDATE_ADD_SKILLS]), ago(4), now)).toBe(K.CANDIDATE_FIRST_CHECK);
  });

  it('walks an employer through setup, first job and publishing', () => {
    expect(pickNudge(org({ verificationStatus: OrgVerificationStatus.UNVERIFIED }), none, null, now)).toBe(K.ORG_FINISH_SETUP);
    expect(pickNudge(org({ verificationStatus: OrgVerificationStatus.PENDING }), none, null, now)).toBeNull();
    expect(pickNudge(org(), none, null, now)).toBe(K.EMPLOYER_FIRST_JOB);
    expect(pickNudge(org({ jobCount: 1, firstJobAt: ago(3) }), none, null, now)).toBe(K.EMPLOYER_PUBLISH_JOB);
    expect(pickNudge(org({ jobCount: 1, firstJobAt: ago(3), hasPublishedJob: true }), none, null, now)).toBeNull();
  });

  it('reminds about applicants waiting 3+ days, alongside setup steps', () => {
    const waiting = org({ jobCount: 1, firstJobAt: ago(9), hasPublishedJob: true, unreviewedApplications: 4, oldestUnreviewedAt: ago(4) });
    expect(pickNudge(waiting, none, null, now)).toBe(K.EMPLOYER_REVIEW_APPLICANTS);
    expect(pickNudge({ ...waiting, oldestUnreviewedAt: ago(1) }, none, null, now)).toBeNull();
    expect(nudgeContent(K.EMPLOYER_REVIEW_APPLICANTS, null, waiting).subject).toBe('4 applicants are waiting for your review');
  });

  it('walks a recruiter through first client and first candidate', () => {
    const agency = org({ orgType: OrgType.STAFFING });
    expect(pickNudge(agency, none, null, now)).toBe(K.RECRUITER_FIRST_CLIENT);
    expect(pickNudge({ ...agency, clientCount: 1, firstClientAt: ago(4) }, none, null, now)).toBe(K.RECRUITER_FIRST_CANDIDATE);
    expect(pickNudge({ ...agency, clientCount: 1, firstClientAt: ago(4), campaignCount: 1 }, none, null, now)).toBeNull();
  });

  it('has email content for every rule, with an in-app link', () => {
    for (const r of RULES) {
      const c = nudgeContent(r.key, 'Asha');
      expect(c.subject.length).toBeGreaterThan(10);
      expect(c.paragraphs[0]).toBe('Hi Asha,');
      expect(c.cta.path.startsWith('/')).toBe(true);
    }
  });

  it('signs the opt-out link per user', () => {
    const t = tipsUnsubscribeToken('user-1');
    expect(verifyTipsUnsubscribeToken('user-1', t)).toBe(true);
    expect(verifyTipsUnsubscribeToken('user-2', t)).toBe(false);
    expect(verifyTipsUnsubscribeToken('user-1', 'x')).toBe(false);
  });
});
