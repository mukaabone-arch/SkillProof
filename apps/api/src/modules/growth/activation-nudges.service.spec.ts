import { NotificationType, OrgType, OrgVerificationStatus, Prisma } from '@prisma/client';
import { ActivationNudgesService } from './activation-nudges.service';

const now = new Date('2026-12-27T05:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

function build(users: unknown[], orgs: unknown[] = [], createImpl?: jest.Mock) {
  const prisma = {
    user: { findMany: jest.fn().mockResolvedValue(users), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    organization: { findMany: jest.fn().mockResolvedValue(orgs) },
    application: { findMany: jest.fn().mockResolvedValue([]) },
    activationNudge: {
      create: createImpl ?? jest.fn().mockResolvedValue({}),
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const notifications = { sendEmail: jest.fn().mockResolvedValue(undefined) };
  const svc = new ActivationNudgesService(prisma as never, notifications as never);
  return { svc, prisma, notifications };
}

const candidateUser = (over: Record<string, unknown> = {}) => ({
  id: 'u1',
  email: 'a@example.com',
  createdAt: daysAgo(5),
  productEmailsOptOutAt: null,
  profile: {
    fullName: 'Asha Rao',
    openToStaffing: false,
    emailNotifications: true,
    deactivatedAt: null,
    deletedAt: null,
    _count: { skillClaims: 0, applications: 0 },
  },
  attempts: [],
  assessmentSessions: [],
  badges: [],
  activationNudges: [],
  ...over,
});

describe('ActivationNudgesService', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret';
  });

  it('claims, then sends the due nudge with an opt-out link', async () => {
    const { svc, prisma, notifications } = build([candidateUser()]);
    await expect(svc.run(now)).resolves.toEqual({ sent: 1, due: 1 });
    expect(prisma.activationNudge.create).toHaveBeenCalledWith({ data: { userId: 'u1', key: 'CANDIDATE_ADD_SKILLS', sentAt: now } });
    const [userId, type, subject, html] = notifications.sendEmail.mock.calls[0];
    expect(userId).toBe('u1');
    expect(type).toBe(NotificationType.ACTIVATION_NUDGE);
    expect(subject).toContain('skills');
    expect(html).toContain('Hi Asha,');
    expect(html).toContain('/email-tips/unsubscribe?u=u1');
  });

  it('skips people who opted out or turned email off', async () => {
    const { svc, notifications } = build([
      candidateUser({ productEmailsOptOutAt: daysAgo(1) }),
      candidateUser({ id: 'u2', profile: { ...candidateUser().profile, emailNotifications: false } }),
    ]);
    await expect(svc.run(now)).resolves.toEqual({ sent: 0, due: 0 });
    expect(notifications.sendEmail).not.toHaveBeenCalled();
  });

  it('does not send when another task already claimed the nudge', async () => {
    const dup = new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
    const { svc, notifications } = build([candidateUser()], [], jest.fn().mockRejectedValue(dup));
    await expect(svc.run(now)).resolves.toEqual({ sent: 0, due: 1 });
    expect(notifications.sendEmail).not.toHaveBeenCalled();
  });

  it('respects the per-run cap', async () => {
    const { svc, notifications } = build([candidateUser(), candidateUser({ id: 'u2' })]);
    await expect(svc.run(now, 1)).resolves.toEqual({ sent: 1, due: 2 });
    expect(notifications.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('nudges one admin per new organization and reports the funnel', async () => {
    const orgs = [
      {
        id: 'o1',
        type: OrgType.EMPLOYER,
        createdAt: daysAgo(4),
        verificationStatus: OrgVerificationStatus.UNVERIFIED,
        jobs: [],
        staffingClients: [],
        _count: { staffingSubmissions: 0, outreachCampaigns: 0 },
        members: [{ user: { id: 'admin1', email: 'e@example.com', productEmailsOptOutAt: null, activationNudges: [] } }],
      },
    ];
    const { svc, notifications } = build([], orgs);
    await expect(svc.run(now)).resolves.toEqual({ sent: 1, due: 1 });
    expect(notifications.sendEmail.mock.calls[0][0]).toBe('admin1');

    const report = await svc.report(now);
    const employer = report.funnels.find((f) => f.audience === 'employer')!;
    expect(employer.steps[0]).toEqual({ label: 'Company signed up', count: 1 });
    expect(employer.steps[1].count).toBe(0);
    expect(report.nudges.find((n) => n.key === 'ORG_FINISH_SETUP')!.dueNow).toBe(1);
    expect(report.enabled).toBe(false);
  });

  it('rejects a bad opt-out token', async () => {
    const { svc } = build([]);
    await expect(svc.setOptOut('u1', 'nope', true)).rejects.toThrow('not valid');
  });
});
