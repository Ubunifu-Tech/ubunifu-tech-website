import Link from 'next/link';
import { requireClient } from '@/lib/console/auth';
import { clientServiceList } from '@/lib/console/services/client-services';
import { EmptyList } from '@/components/console/EmptyList';
import { ServicesTable } from '@/components/services/ServicesTable';
import styles from '../Portal.module.css';
import forms from '@/styles/forms.module.css';

export const metadata = { title: 'Services' };

/**
 * The client's hosting, email and domains, from what is stored: this list
 * never asks the server. A service's own page does.
 */
export default async function PortalServices() {
  const actor = await requireClient();
  const rows = await clientServiceList(actor);

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <h1 className={styles.heading}>Services</h1>
      </div>

      {rows.length === 0 ? (
        <EmptyList
          action={
            <Link href="/requests/new?kind=email" className={forms.button}>
              New request
            </Link>
          }
        >
          Email, hosting, websites and domain names we look after for you appear here.
        </EmptyList>
      ) : (
        <ServicesTable rows={rows} />
      )}
    </main>
  );
}
