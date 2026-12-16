'use server';

import { revalidatePath } from 'next/cache';
import { requireStaff } from '@/lib/console/auth';
import { formText } from '@/lib/console/form';
import { formatTime } from '@/lib/console/money';
import { saveHostingLimits, saveSuspensionNotice, testHostingConnection } from '@/lib/console/services/hosting-server';
import { saveStorefrontUrl } from '@/lib/console/services/storefront';

export type TestState =
  | { status: 'idle' }
  | {
      status: 'done';
      at: string;
      granted: string[];
      summary: string;
      tooBroad: string[];
      capacity: string;
    }
  | { status: 'error'; at: string; message: string };

/**
 * Test connection: asks the server what the token may do. Nothing on the
 * server changes. The service refuses anyone but an owner, whatever the page
 * showed.
 */
export async function testConnection(): Promise<TestState> {
  const staff = await requireStaff();
  const result = await testHostingConnection(staff);
  const at = formatTime(result.checkedAt);
  if (!result.ok) return { status: 'error', at, message: result.message };
  return {
    status: 'done',
    at,
    granted: result.report.rows.filter((row) => row.granted).map((row) => row.key),
    summary: result.report.summary,
    tooBroad: result.report.tooBroad,
    capacity: result.capacity,
  };
}

export type LimitsState = { status: 'idle' | 'done' | 'error'; message?: string };

export async function saveLimits(_previous: LimitsState, formData: FormData): Promise<LimitsState> {
  const staff = await requireStaff();
  const result = await saveHostingLimits({
    staff,
    accounts: formText(formData, 'accounts'),
    diskGb: formText(formData, 'diskGb'),
  });
  if (!result.ok) return { status: 'error', message: result.message };
  revalidatePath('/admin/settings/hosting');
  return { status: 'done', message: result.message };
}

/** The notice before an account may be suspended. The service refuses anyone but an owner. */
export async function saveNotice(_previous: LimitsState, formData: FormData): Promise<LimitsState> {
  const staff = await requireStaff();
  const result = await saveSuspensionNotice({
    staff,
    days: formText(formData, 'days'),
    notices: formText(formData, 'notices'),
    reminders: formData.get('reminders') === 'on',
  });
  if (!result.ok) return { status: 'error', message: result.message };
  revalidatePath('/admin/settings/hosting');
  revalidatePath('/admin/services/[id]', 'page');
  revalidatePath('/admin/projects/[slug]', 'page');
  revalidatePath('/admin/invoices/[number]', 'page');
  return { status: 'done', message: result.message };
}

/** The storefront's address. The service refuses anyone but an owner. */
export async function saveStorefront(_previous: LimitsState, formData: FormData): Promise<LimitsState> {
  const staff = await requireStaff();
  const result = await saveStorefrontUrl({ staff, url: formText(formData, 'url') });
  if (!result.ok) return { status: 'error', message: result.message };
  revalidatePath('/admin/settings/hosting');
  revalidatePath('/admin/services/[id]', 'page');
  revalidatePath('/portal', 'layout');
  return { status: 'done', message: result.message };
}
