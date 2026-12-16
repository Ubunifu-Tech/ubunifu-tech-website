import Link from 'next/link';
import { requireClient } from '@/lib/console/auth';
import { clientServiceList } from '@/lib/console/services/client-services';
import { storefrontUrl } from '@/lib/console/services/storefront';
import { EmptyList } from '@/components/console/EmptyList';
import { ServicesTable } from '@/components/services/ServicesTable';
import styles from '../Portal.module.css';
import forms from '@/styles/forms.module.css';

export const metadata = { title: 'Services' };

/**
 * The client's hosting, email and domains, from what is stored: this list
 * never asks the server. A service's own page does. When the hosting shop
 * has an address, the page offers it, in a new tab: that is where hosting
 * and email are bought and managed.
 */
export default async function PortalServices() {
  const actor = await requireClient();
  const [rows, shop] = await Promise.all([clientServiceList(actor), storefrontUrl()]);

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div className={styles.titleRow}>
          <h1 className={styles.heading}>Services</h1>
          {shop && (
            <div className={styles.headActions}>
              <a href={shop} target="_blank" rel="noreferrer noopener" className={forms.button}>
                Open the hosting shop
              </a>
            </div>
          )}
        </div>
        {shop && (
          <p className={styles.lead}>
            Hosting, business email and domain names are bought and managed in our hosting shop. It opens in a new tab
            and has its own sign-in, separate from this portal. To pay by mobile money instead, raise a request and we
            will arrange it for you.
          </p>
        )}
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
