'use client';

/**
 * Growth: where accounts from the last 60 days stop while getting started,
 * and the activation nudges ("next step" emails) that follow them up. The
 * daily send is off until the API runs with ACTIVATION_NUDGES=on; until
 * then "Send now" sends one batch by hand. Counts only, no names: this page
 * is for spotting the leaky step, not for looking people up.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, getToken } from '@/lib/api';
import { Badge, Button, LoadingState } from '@/components/ui';

type Audience = 'candidate' | 'employer' | 'recruiter';

interface Report {
  enabled: boolean;
  windowDays: number;
  gapDays: number;
  perRun: number;
  wouldSendNext: number;
  funnels: { audience: Audience; steps: { label: string; count: number }[] }[];
  nudges: {
    key: string;
    audience: Audience;
    step: string;
    waitDays: number;
    stuckNow: number;
    dueNow: number;
    sent: number;
    sentInWindow: number;
    converted: number;
  }[];
}

const AUDIENCE_LABEL: Record<Audience, string> = {
  candidate: 'Candidates',
  employer: 'Employers',
  recruiter: 'Recruiters',
};

function pct(n: number, of: number) {
  return of > 0 ? `${Math.round((n / of) * 100)}%` : '–';
}

export default function AdminGrowthPage() {
  const [status, setStatus] = useState<'loading' | 'forbidden' | 'ok'>('loading');
  const [report, setReport] = useState<Report | null>(null);
  const [preview, setPreview] = useState<{ key: string; subject: string; html: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Report>('/admin/growth/activation')
      .then((r) => {
        setReport(r);
        setStatus('ok');
      })
      .catch(() => setStatus('forbidden'));
  }, []);

  useEffect(() => {
    if (!getToken()) {
      setStatus('forbidden');
      return;
    }
    load();
  }, [load]);

  const showPreview = async (key: string) => {
    if (preview?.key === key) return setPreview(null);
    const p = await api<{ subject: string; html: string }>(`/admin/growth/activation/preview/${key}`);
    setPreview({ key, ...p });
  };

  const sendNow = async () => {
    if (!report) return;
    if (!window.confirm(`Send the ${report.wouldSendNext} nudge email${report.wouldSendNext === 1 ? '' : 's'} due now (at most ${report.perRun})?`)) return;
    setSending(true);
    setNotice(null);
    try {
      const r = await api<{ sent: number; due: number }>('/admin/growth/activation/send', { method: 'POST' });
      setNotice(`Sent ${r.sent} of ${r.due} due.`);
      load();
    } catch {
      setNotice('Sending failed. Try again in a minute.');
    } finally {
      setSending(false);
    }
  };

  if (status === 'loading') {
    return (
      <main className="hub">
        <LoadingState />
      </main>
    );
  }
  if (status === 'forbidden' || !report) {
    return (
      <main className="hub">
        <h1>Growth</h1>
        <p className="error">Admins only — log in with a PLATFORM_ADMIN account.</p>
      </main>
    );
  }

  return (
    <main className="hub">
      <h1>Growth</h1>
      <p className="hub-subhead">
        Where accounts from the last {report.windowDays} days stop while getting started, and the &ldquo;next step&rdquo; emails that follow them up.
      </p>

      <section className="card" style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginBottom: 24 }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <strong>Daily send</strong>
            {report.enabled ? <Badge variant="verified">On, 10:30 IST</Badge> : <Badge variant="neutral">Off</Badge>}
          </div>
          <p className="meta" style={{ margin: '6px 0 0' }}>
            {report.wouldSendNext} email{report.wouldSendNext === 1 ? '' : 's'} due now. One per person at most every {report.gapDays} days, each step once, up to{' '}
            {report.perRun} a run.
            {!report.enabled && ' To send daily, set ACTIVATION_NUDGES=on in the API environment.'}
          </p>
          {notice && <p className="meta" style={{ margin: '6px 0 0' }}>{notice}</p>}
        </div>
        <Button onClick={sendNow} disabled={sending || report.wouldSendNext === 0}>
          {sending ? 'Sending…' : 'Send now'}
        </Button>
      </section>

      <h2>Funnels</h2>
      <div className="dashboard-overview-grid" style={{ marginBottom: 24 }}>
        {report.funnels.map((f) => {
          const top = f.steps[0]?.count ?? 0;
          return (
            <section key={f.audience} className="status-card">
              <div className="status-card-label">{AUDIENCE_LABEL[f.audience]}</div>
              <ol style={{ listStyle: 'none', padding: 0, margin: '8px 0 0' }}>
                {f.steps.map((s, i) => (
                  <li key={s.label} style={{ marginBottom: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 14 }}>
                      <span>{s.label}</span>
                      <span>
                        <strong>{s.count}</strong>
                        {i > 0 && <span className="meta"> · {pct(s.count, top)}</span>}
                      </span>
                    </div>
                    <div style={{ height: 6, borderRadius: 3, background: 'var(--ink-12)', marginTop: 4 }}>
                      <div
                        style={{
                          height: 6,
                          borderRadius: 3,
                          width: top > 0 ? `${(s.count / top) * 100}%` : 0,
                          background: 'var(--brand-600, #5B4FE0)',
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          );
        })}
      </div>

      <h2>Nudges</h2>
      <p className="meta">
        <strong>Stuck</strong>: people at this step now. <strong>Due</strong>: will get the email on the next send.{' '}
        <strong>Converted</strong>: of those emailed in the window, how many have since moved past the step.
      </p>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Step</th>
              <th style={{ textAlign: 'left' }}>Who</th>
              <th>After</th>
              <th>Stuck</th>
              <th>Due</th>
              <th>Sent (all time)</th>
              <th>Converted</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {report.nudges.map((n) => (
              <tr key={n.key}>
                <td>{n.step}</td>
                <td>{AUDIENCE_LABEL[n.audience]}</td>
                <td style={{ textAlign: 'center' }}>{n.waitDays}d</td>
                <td style={{ textAlign: 'center' }}>{n.stuckNow}</td>
                <td style={{ textAlign: 'center' }}>{n.dueNow}</td>
                <td style={{ textAlign: 'center' }}>{n.sent}</td>
                <td style={{ textAlign: 'center' }}>
                  {n.sentInWindow > 0 ? `${n.converted} of ${n.sentInWindow} (${pct(n.converted, n.sentInWindow)})` : '–'}
                </td>
                <td>
                  <Button variant="secondary" onClick={() => showPreview(n.key)}>
                    {preview?.key === n.key ? 'Hide email' : 'See email'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {preview && (
        <section className="card" style={{ marginTop: 24 }}>
          <p style={{ margin: '0 0 8px' }}>
            <strong>Subject:</strong> {preview.subject}
          </p>
          <iframe
            title="Email preview"
            sandbox=""
            srcDoc={preview.html}
            style={{ width: '100%', height: 560, border: '1px solid var(--ink-12)', borderRadius: 8, background: '#f4f4f7' }}
          />
        </section>
      )}
    </main>
  );
}
