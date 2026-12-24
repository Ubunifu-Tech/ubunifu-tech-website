import 'server-only';
import type { DnsRecord, DnsRecordInput } from '@/lib/console/dns-rules';
import {
  createDnsRecord,
  deleteDnsRecord,
  getRegistrarDomain,
  listDnsRecords,
  listRegistrarDomains,
  registrarConfigured,
  registrarProblemSentence,
  replaceDnsRecord,
  usesRegistrarDns,
  REGISTRAR_STATUS_LABEL,
  type RegistrarDomain,
} from './godaddy';
import {
  createResellercotzDnsRecord,
  deleteResellercotzDnsRecord,
  getResellercotzDomain,
  listResellercotzDnsRecords,
  listResellercotzDomains,
  replaceResellercotzDnsRecord,
  resellercotzConfigured,
  resellercotzProblemSentence,
  RESELLERCOTZ_NAME,
} from './resellercotz';
import type { ProviderProblem, ProviderResult } from './types';

/**
 * The registrars the console holds clients' domains at, and which one
 * answers for a name. There are two: GoDaddy (godaddy.ts) for every ending
 * it sells, and reseller.co.tz (resellercotz.ts) for names ending .tz,
 * which GoDaddy does not sell. The ending alone decides; a name is never
 * asked about at both.
 *
 * Both answer in the same shapes, so services/registrar.ts and the pages
 * need not know which one they are speaking to.
 */

export type RegistrarId = 'godaddy' | 'tz';

export type Registrar = {
  id: RegistrarId;
  /** The name a domain service carries as its provider once this registrar has answered for it. */
  name: string;
  /** Whether a key or token is set for it. */
  configured(): boolean;
  listDomains(): Promise<ProviderResult<RegistrarDomain[]>>;
  getDomain(domain: string): Promise<ProviderResult<RegistrarDomain>>;
  listDnsRecords(zone: string): Promise<ProviderResult<DnsRecord[]>>;
  createDnsRecord(zone: string, record: DnsRecordInput): Promise<ProviderResult<DnsRecord>>;
  replaceDnsRecord(zone: string, recordId: string, record: DnsRecordInput): Promise<ProviderResult<DnsRecord>>;
  deleteDnsRecord(zone: string, recordId: string): Promise<ProviderResult<null>>;
  /** Whether the records read here are the ones in use, as far as this registrar can say. */
  dnsInUse(domain: RegistrarDomain): boolean;
  /** One sentence for staff about a call that failed. */
  problemSentence(result: { problem: ProviderProblem; detail?: string }): string;
};

const godaddy: Registrar = {
  id: 'godaddy',
  name: 'GoDaddy',
  configured: registrarConfigured,
  listDomains: listRegistrarDomains,
  getDomain: getRegistrarDomain,
  listDnsRecords,
  createDnsRecord,
  replaceDnsRecord,
  deleteDnsRecord,
  dnsInUse: (domain) => usesRegistrarDns(domain.nameServers),
  problemSentence: registrarProblemSentence,
};

const tz: Registrar = {
  id: 'tz',
  name: RESELLERCOTZ_NAME,
  configured: resellercotzConfigured,
  listDomains: listResellercotzDomains,
  getDomain: getResellercotzDomain,
  listDnsRecords: listResellercotzDnsRecords,
  createDnsRecord: createResellercotzDnsRecord,
  replaceDnsRecord: replaceResellercotzDnsRecord,
  deleteDnsRecord: deleteResellercotzDnsRecord,
  // It gives records only for a domain whose DNS it keeps, and says so when it does not.
  dnsInUse: () => true,
  problemSentence: resellercotzProblemSentence,
};

export const REGISTRARS: Record<RegistrarId, Registrar> = { godaddy, tz };

/** Whether a name is Tanzanian: .tz itself or anything under it (.co.tz, .or.tz, .ac.tz, ...). */
export function isTzDomain(domain: string): boolean {
  return /\.tz\.?$/i.test(domain.trim());
}

/** The registrar that answers for a name. */
export function registrarFor(domain: string): Registrar {
  return isTzDomain(domain) ? tz : godaddy;
}

const STATUS_LABEL: Record<string, string> = {
  ...REGISTRAR_STATUS_LABEL,
  PENDING: 'Being registered',
  SUSPENDED: 'Suspended',
  REDEMPTION: 'Expired, can still be redeemed',
  UNKNOWN: 'Not given',
};

/** How a domain stands, in our words; a word neither registrar is known to use is shown as it came. */
export function registrarStatusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}
