'use client';

import { useEffect } from 'react';
import table from '@/styles/table.module.css';

/**
 * On a phone a table's rows are stacked: each row becomes a short block, its
 * cells one under another, each with its column's heading beside it. The
 * stylesheet does the stacking; this copies each heading onto the cells
 * under it, as data-label, which is where the stylesheet reads it from. It
 * also marks each row's leading cell, the first one a phone shows, and a
 * cell that holds nothing, so an empty line is not shown.
 *
 * Done once here for every table in the console, now and later, rather than
 * typed by hand on each cell of sixty tables. It follows the page as rows
 * come and go.
 */
export function PhoneTableLabels() {
  useEffect(() => {
    let queued = 0;

    const label = () => {
      queued = 0;
      for (const element of document.getElementsByClassName(table.table) as HTMLCollectionOf<HTMLTableElement>) {
        const heads = [...(element.tHead?.rows[0]?.cells ?? [])].map(
          (cell) => cell.textContent?.trim() ?? '',
        );
        if (heads.length === 0) continue;
        for (const body of [...element.tBodies, ...(element.tFoot ? [element.tFoot] : [])]) {
          for (const row of body.rows) {
            let column = 0;
            // The cell that says which record this is, or else the first shown.
            const shown = [...row.cells].filter((cell) => !cell.classList.contains(table.deskOnly));
            const lead = shown.find((cell) => cell.classList.contains(table.primary)) ?? shown[0];
            for (const cell of row.cells) {
              if ((cell === lead) !== (cell.dataset.lead === '')) {
                if (cell === lead) cell.dataset.lead = '';
                else delete cell.dataset.lead;
              }
              const text = heads[column] ?? '';
              column += cell.colSpan;
              if (cell.dataset.label !== text) cell.dataset.label = text;
              const empty =
                ['', '—', '-'].includes(cell.textContent?.trim() ?? '') &&
                !cell.querySelector('input, select, textarea, button, a, img, svg');
              if (empty !== (cell.dataset.empty === '')) {
                if (empty) cell.dataset.empty = '';
                else delete cell.dataset.empty;
              }
            }
          }
        }
      }
    };

    const queue = () => {
      if (!queued) queued = requestAnimationFrame(label);
    };

    label();
    const observer = new MutationObserver(queue);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (queued) cancelAnimationFrame(queued);
    };
  }, []);

  return null;
}
