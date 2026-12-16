'use server';

import { revalidatePath } from 'next/cache';
import { requireStaff } from '@/lib/console/auth';
import { formText } from '@/lib/console/form';
import { saveSuspensionNotice } from '@/lib/console/services/hosting-server';
import { saveStorefrontUrl } from '@/lib/console/services/storefront';

export type LimitsState = { status: 'idle' | 'done' | 'error'; message?: string };

/** The notice before a website may be stopped. The service refuses anyone but an owner. */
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
