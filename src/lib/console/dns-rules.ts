/**
 * The rules for a DNS record that need no registrar: which kinds the console
 * writes, what a name and a value may be, and how a record is said in words.
 * No database and no server, so a form and a check can both use them.
 *
 * The registrar is the truth. These rules only stop what it would refuse
 * anyway, or what would break a client's mail or website by a slip.
 */

/** Every kind the registrar lists. */
export const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'SOA', 'CAA'] as const;
export type DnsType = (typeof DNS_TYPES)[number];

/**
 * The kinds the console adds, changes and removes. NS and SOA at the top of
 * a zone belong to the registrar; SRV and CAA are rare enough to be done at
 * the registrar itself, and are shown here read-only.
 */
export const EDITABLE_DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT'] as const;
export type EditableDnsType = (typeof EDITABLE_DNS_TYPES)[number];

export const DNS_TYPE_HINT: Record<EditableDnsType, string> = {
  A: 'Points a name at a server, by its IPv4 address.',
  AAAA: 'Points a name at a server, by its IPv6 address.',
  CNAME: 'Makes a name another name for a different one.',
  MX: 'Says which server takes the mail for the domain.',
  TXT: 'Text other services read: proof of ownership, and who may send mail.',
};

/** What the registrar allows, in seconds. */
export const DNS_TTL_MIN = 600;
export const DNS_TTL_MAX = 86_400;
export const DNS_TTL_DEFAULT = 3_600;
export const DNS_TTL_CHOICES: readonly { seconds: number; label: string }[] = [
  { seconds: 600, label: '10 minutes' },
  { seconds: 3_600, label: '1 hour' },
  { seconds: 14_400, label: '4 hours' },
  { seconds: 86_400, label: '1 day' },
];

/** A record as the registrar holds it: the fields the console reads. */
export type DnsRecord = {
  /** Null on a record the registrar gave no id for; such a record cannot be changed here. */
  id: string | null;
  name: string;
  type: DnsType;
  data: string;
  ttl: number;
  priority: number | null;
};

/** A record a person typed, checked and ready to send. */
export type DnsRecordInput = { name: string; type: EditableDnsType; data: string; ttl: number; priority: number | null };

export type DnsField = 'type' | 'name' | 'data' | 'ttl' | 'priority';
export type DnsRead = { ok: true; record: DnsRecordInput } | { ok: false; field: DnsField; message: string };

export function isEditableDnsType(type: string): type is EditableDnsType {
  return (EDITABLE_DNS_TYPES as readonly string[]).includes(type);
}

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
/** A label that may start with an underscore, as _dmarc and _acme-challenge do. */
const SERVICE_LABEL = /^_?(?!-)[a-z0-9-]{1,62}(?<!-)$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function isIpv6(text: string): boolean {
  if (!/^[0-9a-f:]+$/i.test(text) || !text.includes(':')) return false;
  const halves = text.split('::');
  if (halves.length > 2) return false;
  const groups = halves.flatMap((half) => (half === '' ? [] : half.split(':')));
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return false;
  return halves.length === 2 ? groups.length <= 7 : groups.length === 8;
}

/** A full host name, such as mail.example.com: at least two labels, the last one letters. */
function isHostName(text: string): boolean {
  if (text.length > 253) return false;
  const labels = text.split('.');
  if (labels.length < 2) return false;
  if (!/^[a-z]{2,63}$/.test(labels[labels.length - 1]!)) return false;
  return labels.every((label) => LABEL.test(label));
}

/**
 * The name as the registrar writes it: "@" for the domain itself, otherwise
 * the part before the domain. A person may type the whole name; the domain
 * is taken off the end.
 */
export function readDnsName(typed: string, zone: string): string | null {
  let name = typed.trim().toLowerCase().replace(/\.$/, '');
  if (name === '' || name === '@' || name === zone) return '@';
  if (name.endsWith(`.${zone}`)) name = name.slice(0, -zone.length - 1);
  if (name.length > 253 - zone.length - 1) return null;
  const labels = name.split('.');
  const first = labels[0]!;
  const rest = first === '*' ? labels.slice(1) : labels;
  if (first === '*' && rest.length === 0) return '*';
  return rest.every((label) => SERVICE_LABEL.test(label)) ? name : null;
}

/** Reads what a person typed for a record on `zone`. Says which field is wrong, in a sentence. */
export function readDnsRecord(
  typed: { type: string; name: string; data: string; ttl: string | number; priority?: string | number | null },
  zone: string,
): DnsRead {
  if (!isEditableDnsType(typed.type)) {
    return { ok: false, field: 'type', message: 'Choose the kind of record: A, AAAA, CNAME, MX or TXT.' };
  }
  const type = typed.type;
  const name = readDnsName(typed.name, zone);
  if (name === null) {
    return { ok: false, field: 'name', message: `Write the name as the part before ${zone}, such as www or mail, or @ for the domain itself.` };
  }
  if (name.startsWith('*') && type !== 'A' && type !== 'AAAA' && type !== 'CNAME') {
    return { ok: false, field: 'name', message: 'A name with * works only for A, AAAA and CNAME records.' };
  }
  if (type === 'CNAME' && name === '@') {
    return { ok: false, field: 'name', message: 'The domain itself cannot be a CNAME. Use a name such as www, or an A record for the domain.' };
  }

  const ttl = typeof typed.ttl === 'number' ? typed.ttl : Number(String(typed.ttl).trim() || DNS_TTL_DEFAULT);
  if (!Number.isInteger(ttl) || ttl < DNS_TTL_MIN || ttl > DNS_TTL_MAX) {
    return { ok: false, field: 'ttl', message: 'Choose how long it is remembered, from 10 minutes to 1 day.' };
  }

  let data = typed.data.trim();
  let priority: number | null = null;
  if (type === 'A') {
    if (!IPV4.test(data)) return { ok: false, field: 'data', message: 'An A record points at an IPv4 address, such as 76.76.21.21.' };
  } else if (type === 'AAAA') {
    if (!isIpv6(data)) return { ok: false, field: 'data', message: 'An AAAA record points at an IPv6 address, such as 2606:4700::1111.' };
    data = data.toLowerCase();
  } else if (type === 'CNAME' || type === 'MX') {
    data = data.toLowerCase().replace(/\.$/, '');
    if (!isHostName(data)) {
      return {
        ok: false,
        field: 'data',
        message:
          type === 'CNAME'
            ? 'A CNAME points at another name, written in full, such as cname.vercel-dns.com.'
            : 'An MX record names a mail server, written in full, such as mail.example.com.',
      };
    }
    if (type === 'MX') {
      const raw = typed.priority ?? '';
      priority = typeof raw === 'number' ? raw : Number(String(raw).trim() === '' ? 10 : String(raw).trim());
      if (!Number.isInteger(priority) || priority < 0 || priority > 65_535) {
        return { ok: false, field: 'priority', message: 'The priority is a whole number from 0 to 65535. The lowest is tried first.' };
      }
    }
  } else {
    // TXT: the registrar adds the quotes; a person who typed them meant the text inside.
    if (data.length >= 2 && data.startsWith('"') && data.endsWith('"')) data = data.slice(1, -1);
    if (!data) return { ok: false, field: 'data', message: 'Enter the text for the record.' };
    if (data.length > 1_000) return { ok: false, field: 'data', message: 'That text is too long for one record: 1,000 characters at most.' };
    if (/[\u0000-\u001f\u007f]/.test(data)) return { ok: false, field: 'data', message: 'The text cannot hold a line break or a tab.' };
  }
  return { ok: true, record: { name, type, data, ttl, priority } };
}

/** The whole name a record answers for, for a person: www.example.com, or the domain itself. */
export function dnsFullName(name: string, zone: string): string {
  return name === '@' || name === '' ? zone : `${name}.${zone}`;
}

/** How long a record is remembered, in words. */
export function formatTtl(seconds: number): string {
  if (seconds % 86_400 === 0) return seconds === 86_400 ? '1 day' : `${seconds / 86_400} days`;
  if (seconds % 3_600 === 0) return seconds === 3_600 ? '1 hour' : `${seconds / 3_600} hours`;
  if (seconds % 60 === 0) return `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

/** One record in a line, for Activity: "A www.example.com to 76.76.21.21". Long text is cut. */
export function describeDnsRecord(record: { name: string; type: string; data: string; priority?: number | null }, zone: string): string {
  const value = record.data.length > 60 ? `${record.data.slice(0, 57)}...` : record.data;
  const priority = record.type === 'MX' && record.priority != null ? `, priority ${record.priority}` : '';
  return `${record.type} ${dnsFullName(record.name, zone)} to ${value}${priority}`;
}

/**
 * Whether the console may change or remove this record. Not the registrar's
 * own NS and SOA at the top of the zone, not a kind it does not write, and
 * not one the registrar gave no id for.
 */
export function dnsRecordEditable(record: DnsRecord): boolean {
  return record.id !== null && isEditableDnsType(record.type);
}

/** Records in the order a person reads a zone: the domain first, then by name, then by kind. */
export function sortDnsRecords(records: readonly DnsRecord[]): DnsRecord[] {
  const order = (type: string) => DNS_TYPES.indexOf(type as DnsType);
  const rank = (name: string) => (name === '@' ? '' : name);
  return [...records].sort(
    (a, b) =>
      rank(a.name).localeCompare(rank(b.name)) ||
      order(a.type) - order(b.type) ||
      (a.priority ?? 0) - (b.priority ?? 0) ||
      a.data.localeCompare(b.data),
  );
}
