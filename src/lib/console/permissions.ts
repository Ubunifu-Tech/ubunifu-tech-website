import type { StaffRole } from '@/generated/prisma/client';

/**
 * What a role may do. Client-safe: the settings screen and the navigation
 * read these lists, and the server enforces them in every page and action.
 *
 * Everyone on the team can see clients, projects and requests, and tick off
 * the tasks they are given. These decide who can change things, and who can
 * see money and documents, which carry the prices.
 */

export const PERMISSIONS = [
  {
    key: 'enquiries',
    label: 'Enquiries',
    description: 'See new enquiries and decide what happens to them.',
  },
  {
    key: 'clients',
    label: 'Clients and their people',
    description: 'Add clients, invite their people, and choose the main contact.',
  },
  {
    key: 'projects',
    label: 'Run projects',
    description: 'Start projects, move them between stages, and choose who leads.',
  },
  {
    key: 'fees',
    label: 'Fees',
    description: 'Set what a project costs. Fees go into every proposal and agreement.',
  },
  {
    key: 'invoices',
    label: 'Invoices and payments',
    description: 'See money, raise invoices, record payments, and handle renewals.',
  },
  {
    key: 'finance',
    label: 'Costs and reports',
    description:
      'Record costs and income from our products, and see the financial reports and profit.',
  },
  {
    key: 'documents',
    label: 'Documents',
    description: 'See, write and send proposals and agreements, prices included.',
  },
  {
    key: 'requests',
    label: 'Client requests',
    description: 'Reply to requests and change where they stand.',
  },
  {
    key: 'journal',
    label: 'Journal',
    description: 'Write, publish and take down journal posts on the website.',
  },
  {
    key: 'billing_settings',
    label: 'Billing details',
    description: 'Change the company details printed on invoices, receipts and agreements.',
  },
  {
    key: 'services',
    label: 'Hosting and email',
    description:
      'See clients\' hosting, email, websites and domains, record what they bought, link websites and change a domain\'s DNS records. Stopping a website and removing a service stay with owners.',
  },
] as const;

export type Permission = (typeof PERMISSIONS)[number]['key'];

export const PERMISSION_KEYS: readonly Permission[] = PERMISSIONS.map((permission) => permission.key);

/** Roles whose permissions can be changed. Owners always have every one. */
export const CONFIGURABLE_ROLES = ['admin', 'member'] as const satisfies readonly StaffRole[];
export type ConfigurableRole = (typeof CONFIGURABLE_ROLES)[number];

export type RolePermissions = Record<ConfigurableRole, Permission[]>;

export const DEFAULT_PERMISSIONS: RolePermissions = {
  admin: [...PERMISSION_KEYS],
  member: ['clients', 'projects', 'documents', 'requests', 'journal'],
};

/**
 * The permissions that existed before saved settings began recording which
 * ones the owner had seen. A permission added since then is not in an old
 * saved list, and that does not mean an owner turned it off: until the
 * settings are saved again it takes its default, so a new permission that is
 * on for admins is on for them from the day it ships.
 */
const KNOWN_BEFORE_SERVICES: readonly Permission[] = PERMISSION_KEYS.filter((key) => key !== 'services');

/** What is stored: each role's list, and the permissions the form showed when it was saved. */
export type StoredRolePermissions = RolePermissions & { known: Permission[] };

/** What to store for these choices. */
export function storedRolePermissions(chosen: RolePermissions): StoredRolePermissions {
  return { ...chosen, known: [...PERMISSION_KEYS] };
}

/** Reads what is stored, keeping only known permissions, falling back to defaults. */
export function readRolePermissions(stored: unknown): RolePermissions {
  const source = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const known: readonly unknown[] = Array.isArray(source.known) ? source.known : KNOWN_BEFORE_SERVICES;
  const pick = (role: ConfigurableRole): Permission[] => {
    const list = source[role];
    if (!Array.isArray(list)) return [...DEFAULT_PERMISSIONS[role]];
    return PERMISSION_KEYS.filter((key) =>
      known.includes(key) ? list.includes(key) : DEFAULT_PERMISSIONS[role].includes(key),
    );
  };
  return { admin: pick('admin'), member: pick('member') };
}

export function permissionsForRole(role: StaffRole, stored: RolePermissions): Permission[] {
  return role === 'owner' ? [...PERMISSION_KEYS] : stored[role];
}

/** Said when an action is refused, in the words a person would use. */
export const NO_PERMISSION = 'Your role does not allow this. Ask an owner if you need it.';

/**
 * Said when a save arrives after the session ended, from an action that uses
 * staffForAction. The form shows it with a Sign in link that opens in a new
 * tab (href "/sign-in", target _blank), so what is on screen stays there.
 */
export const STAFF_SIGNED_OUT =
  'You were signed out. Sign in again in a new tab, then come back here and save.';
