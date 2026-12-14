import type { ServiceState } from '@/lib/console/service-rules';
import forms from '@/styles/forms.module.css';

const TONE_CLASS: Record<ServiceState['tone'], string> = {
  live: forms.badgeLive,
  good: forms.badgeGood,
  warn: forms.badgeWarn,
  bad: forms.badgeBad,
  neutral: '',
};

/** A service's or a mailbox's state: the word, with its mark, from the one fixed list. */
export function ServiceStatus({ state }: { state: Pick<ServiceState, 'word' | 'tone'> }) {
  return <span className={`${forms.badge} ${TONE_CLASS[state.tone] ?? ''}`}>{state.word}</span>;
}
