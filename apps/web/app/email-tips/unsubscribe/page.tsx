'use client';

/**
 * The "Stop these tips" link in activation nudge emails (the "next step"
 * reminders new accounts get). Works signed out: the link carries an HMAC
 * token for this one user (see the API's activation-nudges.rules.ts). Only
 * tips stop; emails about applications, interviews and billing still come.
 */
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import PublicNav from '@/components/PublicNav';
import { api } from '@/lib/api';

function StopTips() {
  const params = useSearchParams();
  const u = params.get('u') ?? '';
  const t = params.get('t') ?? '';
  const [state, setState] = useState<'working' | 'off' | 'on' | 'failed'>('working');

  const set = (stop: boolean) =>
    api('/growth/tips-unsubscribe', { method: 'POST', body: JSON.stringify({ u, t, stop }) })
      .then(() => setState(stop ? 'off' : 'on'))
      .catch(() => setState('failed'));

  useEffect(() => {
    if (!u || !t) {
      setState('failed');
      return;
    }
    set(true);
  }, [u, t]);

  if (state === 'working') return <p>Updating your settings…</p>;
  if (state === 'failed') {
    return (
      <>
        <h1>That link didn’t work</h1>
        <p>
          Try the link in the email again, or <Link href="/contact">contact us</Link> and we’ll stop them for you.
        </p>
      </>
    );
  }
  if (state === 'on') {
    return (
      <>
        <h1>Tips are back on</h1>
        <p>We’ll send the occasional next-step tip while you’re getting started.</p>
      </>
    );
  }
  return (
    <>
      <h1>No more tips</h1>
      <p>We won’t send you any more getting-started tips. Emails about your applications, interviews and account still come as usual.</p>
      <p>
        <button type="button" className="btn btn-secondary" onClick={() => set(false)}>
          Undo
        </button>
      </p>
    </>
  );
}

export default function TipsUnsubscribePage() {
  return (
    <>
      <PublicNav />
      <main className="container-standard" style={{ maxWidth: 640 }}>
        <Suspense fallback={null}>
          <StopTips />
        </Suspense>
      </main>
    </>
  );
}
