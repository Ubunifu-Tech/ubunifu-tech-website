#!/usr/bin/env node
/**
 * Stops a production build that is missing the variables the console cannot
 * work without.
 *
 * Without this the build goes green and the site deploys, and the first sign of
 * trouble is a member of staff being told a sign-in link is on its way when none
 * could be made. Failing here keeps the previous deployment live instead.
 *
 * Runs first in the build, before anything touches the database, so a
 * misconfigured deploy never migrates. Only production builds are checked:
 * previews and local builds are allowed to run without these.
 */

if (process.env.VERCEL_ENV !== 'production') process.exit(0);

const REQUIRED = ['DATABASE_URL', 'CONSOLE_SESSION_SECRET', 'RESEND_API_KEY'];

// These switch their feature off gracefully when unset, so they only warn.
const OPTIONAL = {
  ANTHROPIC_API_KEY: 'the chat and the drafting assistant are switched off',
  BLOB_READ_WRITE_TOKEN: 'file uploads are switched off',
  VERCEL_ACCESS_TOKEN: 'websites on Vercel cannot be linked, stopped or resumed from the console',
  CRON_SECRET: 'the daily run (/api/cron/services) answers 401, so the team is not told what is renewing and no overdue reminder is sent',
};

const isEmpty = (name) => !(process.env[name] ?? '').trim();

for (const [name, effect] of Object.entries(OPTIONAL)) {
  if (isEmpty(name)) console.warn(`[env] ${name} is not set, so ${effect}.`);
}

// A stand-in is for a laptop. The app refuses it in production too;
// stopping here says so before anything is deployed.
if ((process.env.VERCEL_ACCESS_TOKEN ?? '').trim() === 'fake') {
  console.error(
    '\n[env] VERCEL_ACCESS_TOKEN is "fake", the stand-in for Vercel, in the Production environment. Set a real token or leave it empty.\n',
  );
  process.exit(1);
}
// And for the stand-in for the domain registrar.
if ((process.env.GODADDY_ACCESS_TOKEN ?? '').trim() === 'fake') {
  console.error(
    '\n[env] GODADDY_ACCESS_TOKEN is "fake", the stand-in for the registrar, in the Production environment. Set a real token or leave it empty.\n',
  );
  process.exit(1);
}
// And for the stand-in for the .tz registrar.
if ((process.env.RESELLERCOTZ_API_KEY ?? '').trim() === 'fake') {
  console.error(
    '\n[env] RESELLERCOTZ_API_KEY is "fake", the stand-in for the .tz registrar, in the Production environment. Set a real key or leave it empty.\n',
  );
  process.exit(1);
}
const missing = REQUIRED.filter(isEmpty);
if (missing.length) {
  console.error(
    `\n[env] Missing in the Production environment: ${missing.join(', ')}.` +
      '\n[env] The deployment has been stopped; the previous one stays live. Add them in Vercel under Settings, Environment Variables, then redeploy.\n',
  );
  process.exit(1);
}

console.log('[env] Production variables are set.');
