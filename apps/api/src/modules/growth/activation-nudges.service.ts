import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  ActivationNudgeKey,
  ApplicationStatus,
  AssessmentSessionStatus,
  AttemptStatus,
  JobStatus,
  NotificationType,
  OrgType,
  OrgVerificationStatus,
  Prisma,
  Role,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { WEB_BASE_URL } from '../../config/web-base-url';
import { NotificationsService } from '../notifications/notifications.service';
import { renderNotificationEmail } from '../notifications/notification-email.template';
import { escapeHtml, firstName } from '../outreach/outreach.util';
import {
  Audience,
  CandidateFacts,
  DAY_MS,
  Facts,
  NUDGE_GAP_DAYS,
  NUDGE_WINDOW_DAYS,
  NUDGES_PER_RUN,
  OrgFacts,
  RULES,
  isDue,
  isStuck,
  nudgeContent,
  orgAudience,
  pickNudge,
  tipsUnsubscribeToken,
  verifyTipsUnsubscribeToken,
} from './activation-nudges.rules';

const FINISHED_ATTEMPT: AttemptStatus[] = [
  AttemptStatus.SUBMITTED,
  AttemptStatus.GRADING,
  AttemptStatus.GRADED,
  AttemptStatus.FAILED_INTEGRITY,
];
const UNFINISHED_SESSION: AssessmentSessionStatus[] = [AssessmentSessionStatus.IN_PROGRESS, AssessmentSessionStatus.EXPIRED];

interface Person {
  userId: string;
  name: string | null;
  audience: Audience;
  facts: Facts;
  /** Allowed to receive a nudge at all (has email, hasn't opted out, account active). */
  canEmail: boolean;
  sent: Map<ActivationNudgeKey, Date>;
}

/** Turns the cron on. Anything else (unset included) leaves sending to the admin "Send now" button. */
export function nudgesEnabled(): boolean {
  return (process.env.ACTIVATION_NUDGES ?? '').trim().toLowerCase() === 'on';
}

@Injectable()
export class ActivationNudgesService {
  private readonly logger = new Logger(ActivationNudgesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Everyone who signed up in the window, with the facts the rules need. */
  async loadPeople(now = new Date()): Promise<Person[]> {
    const since = new Date(now.getTime() - NUDGE_WINDOW_DAYS * DAY_MS);
    const [candidates, orgPeople] = await Promise.all([this.loadCandidates(since, now), this.loadOrgPeople(since)]);
    return [...candidates, ...orgPeople];
  }

  private async loadCandidates(since: Date, now: Date): Promise<Person[]> {
    const users = await this.prisma.user.findMany({
      where: {
        role: Role.CANDIDATE,
        createdAt: { gte: since },
        deletedAt: null,
        OR: [{ profile: null }, { profile: { isInternalTestAccount: false } }],
      },
      select: {
        id: true,
        email: true,
        createdAt: true,
        productEmailsOptOutAt: true,
        profile: {
          select: {
            fullName: true,
            openToStaffing: true,
            emailNotifications: true,
            deactivatedAt: true,
            deletedAt: true,
            _count: { select: { skillClaims: true, applications: true } },
          },
        },
        attempts: { select: { createdAt: true, status: true } },
        assessmentSessions: { select: { createdAt: true, status: true } },
        badges: {
          where: { revokedAt: null, expiresAt: { gt: now } },
          select: { issuedAt: true },
          orderBy: { issuedAt: 'asc' },
          take: 1,
        },
        activationNudges: { select: { key: true, sentAt: true } },
      },
    });
    return users.map((u) => {
      const starts = [...u.attempts.map((a) => a.createdAt), ...u.assessmentSessions.map((s) => s.createdAt)].sort(
        (a, b) => a.getTime() - b.getTime(),
      );
      const facts: CandidateFacts = {
        kind: 'candidate',
        createdAt: u.createdAt,
        skillCount: u.profile?._count.skillClaims ?? 0,
        firstStartAt: starts[0] ?? null,
        finishedAny:
          u.attempts.some((a) => FINISHED_ATTEMPT.includes(a.status)) ||
          u.assessmentSessions.some((s) => !UNFINISHED_SESSION.includes(s.status)),
        firstBadgeAt: u.badges[0]?.issuedAt ?? null,
        applicationCount: u.profile?._count.applications ?? 0,
        openToStaffing: u.profile?.openToStaffing ?? false,
      };
      return {
        userId: u.id,
        name: u.profile?.fullName ?? null,
        audience: 'candidate' as const,
        facts,
        canEmail:
          !!u.email &&
          !u.productEmailsOptOutAt &&
          u.profile?.emailNotifications !== false &&
          !u.profile?.deactivatedAt &&
          !u.profile?.deletedAt,
        sent: new Map(u.activationNudges.map((n) => [n.key, n.sentAt])),
      };
    });
  }

  /**
   * One person per organization: its first admin. Orgs created in the
   * window only, so long-standing customers never get "getting started" mail.
   */
  private async loadOrgPeople(since: Date): Promise<Person[]> {
    const orgs = await this.prisma.organization.findMany({
      where: { createdAt: { gte: since }, deactivatedAt: null },
      select: {
        id: true,
        type: true,
        createdAt: true,
        verificationStatus: true,
        jobs: { select: { createdAt: true, status: true } },
        staffingClients: { select: { createdAt: true }, orderBy: { createdAt: 'asc' } },
        _count: { select: { staffingSubmissions: true, outreachCampaigns: true } },
        members: {
          where: { user: { role: Role.EMPLOYER_ADMIN, deletedAt: null } },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: {
            user: {
              select: {
                id: true,
                email: true,
                productEmailsOptOutAt: true,
                activationNudges: { select: { key: true, sentAt: true } },
              },
            },
          },
        },
      },
    });
    const orgIds = orgs.map((o) => o.id);
    const waiting = orgIds.length
      ? await this.prisma.application.findMany({
          where: { status: ApplicationStatus.APPLIED, job: { orgId: { in: orgIds } } },
          select: { createdAt: true, job: { select: { orgId: true } } },
        })
      : [];
    const waitingByOrg = new Map<string, Date[]>();
    for (const a of waiting) {
      const list = waitingByOrg.get(a.job.orgId) ?? [];
      list.push(a.createdAt);
      waitingByOrg.set(a.job.orgId, list);
    }

    const people: Person[] = [];
    for (const o of orgs) {
      const admin = o.members[0]?.user;
      if (!admin) continue;
      const jobDates = o.jobs.map((j) => j.createdAt).sort((a, b) => a.getTime() - b.getTime());
      const apps = (waitingByOrg.get(o.id) ?? []).sort((a, b) => a.getTime() - b.getTime());
      const facts: OrgFacts = {
        kind: 'org',
        orgType: o.type,
        orgCreatedAt: o.createdAt,
        verificationStatus: o.verificationStatus,
        jobCount: o.jobs.length,
        firstJobAt: jobDates[0] ?? null,
        hasPublishedJob: o.jobs.some((j) => j.status !== JobStatus.DRAFT),
        unreviewedApplications: apps.length,
        oldestUnreviewedAt: apps[0] ?? null,
        clientCount: o.staffingClients.length,
        firstClientAt: o.staffingClients[0]?.createdAt ?? null,
        submissionCount: o._count.staffingSubmissions,
        campaignCount: o._count.outreachCampaigns,
      };
      people.push({
        userId: admin.id,
        name: null,
        audience: orgAudience(facts),
        facts,
        canEmail: !!admin.email && !admin.productEmailsOptOutAt,
        sent: new Map(admin.activationNudges.map((n) => [n.key, n.sentAt])),
      });
    }
    return people;
  }

  /** Sends the nudges that are due. Returns how many went out. */
  async run(now = new Date(), limit = NUDGES_PER_RUN): Promise<{ sent: number; due: number }> {
    const people = await this.loadPeople(now);
    let sent = 0;
    let due = 0;
    for (const p of people) {
      if (!p.canEmail) continue;
      const last = [...p.sent.values()].sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
      const key = pickNudge(p.facts, new Set(p.sent.keys()), last, now);
      if (!key) continue;
      due++;
      if (sent >= limit) continue;
      // Claim first: the unique (userId, key) row means two API tasks can't both send it.
      try {
        await this.prisma.activationNudge.create({ data: { userId: p.userId, key, sentAt: now } });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
        throw e;
      }
      const c = nudgeContent(key, firstName(p.name), p.facts);
      await this.notifications.sendEmail(p.userId, NotificationType.ACTIVATION_NUDGE, c.subject, this.renderHtml(p.userId, c));
      sent++;
    }
    this.logger.log(`Activation nudges: ${sent} sent, ${due} due`);
    return { sent, due };
  }

  renderHtml(userId: string, c: ReturnType<typeof nudgeContent>): string {
    const stop = `${WEB_BASE_URL}/email-tips/unsubscribe?u=${encodeURIComponent(userId)}&t=${encodeURIComponent(tipsUnsubscribeToken(userId))}`;
    return renderNotificationEmail(
      c.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join(''),
      { label: c.cta.label, url: `${WEB_BASE_URL}${c.cta.path}` },
      `<p style="color:#7b8794;font-size:12px;margin-top:24px;">You’re getting this because you recently joined MyAmbii. ` +
        `We send at most one of these tips every ${NUDGE_GAP_DAYS} days, and only while you’re getting started. ` +
        `<a href="${stop}" style="color:#7b8794;">Stop these tips</a></p>`,
    );
  }

  /** The admin Growth page: where new accounts stop, and how each nudge is doing. */
  async report(now = new Date()) {
    const people = await this.loadPeople(now);
    const c = people.filter((p) => p.facts.kind === 'candidate').map((p) => p.facts as CandidateFacts);
    const orgs = people.filter((p) => p.facts.kind === 'org');
    const emp = orgs.filter((p) => p.audience === 'employer').map((p) => p.facts as OrgFacts);
    const rec = orgs.filter((p) => p.audience === 'recruiter').map((p) => p.facts as OrgFacts);
    const count = <T>(list: T[], fn: (x: T) => boolean) => list.filter(fn).length;

    const funnels = [
      {
        audience: 'candidate' as const,
        steps: [
          { label: 'Signed up', count: c.length },
          { label: 'Added skills', count: count(c, (f) => f.skillCount > 0 || !!f.firstStartAt || !!f.firstBadgeAt) },
          { label: 'Started a skill check', count: count(c, (f) => !!f.firstStartAt || !!f.firstBadgeAt) },
          { label: 'Finished a skill check', count: count(c, (f) => f.finishedAny || !!f.firstBadgeAt) },
          { label: 'Earned a badge', count: count(c, (f) => !!f.firstBadgeAt) },
          { label: 'Applied or open to recruiters', count: count(c, (f) => f.applicationCount > 0 || f.openToStaffing) },
        ],
      },
      {
        audience: 'employer' as const,
        steps: [
          { label: 'Company signed up', count: emp.length },
          { label: 'Setup finished', count: count(emp, (f) => f.verificationStatus !== OrgVerificationStatus.UNVERIFIED) },
          { label: 'Verified', count: count(emp, (f) => f.verificationStatus === OrgVerificationStatus.VERIFIED) },
          { label: 'Created a job', count: count(emp, (f) => f.jobCount > 0) },
          { label: 'Published a job', count: count(emp, (f) => f.hasPublishedJob) },
        ],
      },
      {
        audience: 'recruiter' as const,
        steps: [
          { label: 'Agency signed up', count: rec.length },
          { label: 'Setup finished', count: count(rec, (f) => f.verificationStatus !== OrgVerificationStatus.UNVERIFIED) },
          { label: 'Verified', count: count(rec, (f) => f.verificationStatus === OrgVerificationStatus.VERIFIED) },
          { label: 'Added a client', count: count(rec, (f) => f.clientCount > 0) },
          { label: 'Submitted or contacted a candidate', count: count(rec, (f) => f.submissionCount > 0 || f.campaignCount > 0) },
        ],
      },
    ];

    // Sent/converted count every nudge ever sent, not only this window's sign-ups.
    const [sentRows, factsById] = await Promise.all([
      this.prisma.activationNudge.groupBy({ by: ['key'], _count: { _all: true } }),
      Promise.resolve(new Map(people.map((p) => [p.userId, p.facts]))),
    ]);
    const sentByKey = new Map(sentRows.map((r) => [r.key, r._count._all]));
    const inWindow = await this.prisma.activationNudge.findMany({
      where: { userId: { in: [...factsById.keys()] } },
      select: { userId: true, key: true },
    });

    const nudges = RULES.map((r) => {
      const ofKey = inWindow.filter((n) => n.key === r.key);
      const facts = (userId: string) => factsById.get(userId);
      const audienceOf = (p: Person) => p.audience === r.audience || (r.key === ActivationNudgeKey.EMPLOYER_REVIEW_APPLICANTS && p.facts.kind === 'org');
      return {
        key: r.key,
        audience: r.audience,
        step: r.step,
        waitDays: r.waitDays,
        stuckNow: people.filter((p) => audienceOf(p) && isStuck(r.key, p.facts)).length,
        dueNow: people.filter((p) => p.canEmail && !p.sent.has(r.key) && audienceOf(p) && isDue(r, p.facts, now)).length,
        sent: sentByKey.get(r.key) ?? 0,
        sentInWindow: ofKey.length,
        converted: ofKey.filter((n) => {
          const f = facts(n.userId);
          return !!f && !isStuck(r.key, f);
        }).length,
      };
    });

    const wouldSendNext = people.filter((p) => {
      if (!p.canEmail) return false;
      const last = [...p.sent.values()].sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
      return !!pickNudge(p.facts, new Set(p.sent.keys()), last, now);
    }).length;

    return {
      enabled: nudgesEnabled(),
      windowDays: NUDGE_WINDOW_DAYS,
      gapDays: NUDGE_GAP_DAYS,
      perRun: NUDGES_PER_RUN,
      wouldSendNext,
      funnels,
      nudges,
    };
  }

  /** What one nudge's email looks like, for the admin page. */
  preview(key: ActivationNudgeKey, adminUserId: string) {
    const c = nudgeContent(key, 'Priya', {
      kind: 'org',
      orgType: OrgType.EMPLOYER,
      orgCreatedAt: new Date(),
      verificationStatus: OrgVerificationStatus.VERIFIED,
      jobCount: 1,
      firstJobAt: new Date(),
      hasPublishedJob: true,
      unreviewedApplications: 4,
      oldestUnreviewedAt: new Date(),
      clientCount: 0,
      firstClientAt: null,
      submissionCount: 0,
      campaignCount: 0,
    });
    return { subject: c.subject, html: this.renderHtml(adminUserId, c) };
  }

  /** One-click link in the email; works signed out. on=false stops tips, on=true is the page's Undo. */
  async setOptOut(userId: string, token: string, optOut: boolean) {
    if (!verifyTipsUnsubscribeToken(userId, token)) throw new BadRequestException('This link is not valid.');
    const res = await this.prisma.user.updateMany({
      where: { id: userId, deletedAt: null },
      data: { productEmailsOptOutAt: optOut ? new Date() : null },
    });
    if (res.count === 0) throw new BadRequestException('This link is not valid.');
    return { tips: optOut ? 'off' : 'on' };
  }
}
