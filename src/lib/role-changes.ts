/**
 * Mid-term role changes (`Term.role_changes`): a party's role at a date, and the Swedish text
 * the site shows for a change. Everything comes from the term record; nothing here names a
 * party, a term or a government.
 */
import { PARTIES } from '@/schema/promise';
import type { Term } from '@/schema/term';
import { formatDate } from '@/lib/start-page';
import { partyName } from '@/lib/promise-labels';
import { ROLE_LABELS, partyRole, type Role } from '@/lib/terms';

type TermRoles = Pick<Term, 'roles'> & {
  role_changes?: readonly Term['role_changes'][number][] | undefined;
};

export interface RolePeriod {
  role: Role;
  /** Date the role took effect; undefined for the role at the start of the term. */
  from?: string;
  /** Swedish note from the term record explaining the change. */
  note?: string;
}

/** Lower-case role before "från den": "i opposition från den 7 juli 2021". */
const ROLE_AFTER: Record<Role, string> = {
  government: 'regeringsparti',
  support: 'stödparti',
  opposition: 'i opposition',
};

/** Short lower-case role for the period bar subtitle: "Stödparti, sedan opposition". */
const ROLE_SHORT: Record<Role, string> = {
  government: 'regeringsparti',
  support: 'stödparti',
  opposition: 'opposition',
};

function changesFor(term: TermRoles, party: string): Term['role_changes'] {
  return (term.role_changes ?? [])
    .filter((c) => c.party === party)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The party's roles through the term, oldest first: the starting role, then one period per
 * change. Empty when the term record has no role for the party (pending roles).
 */
export function partyRoleHistory(term: TermRoles, party: string): RolePeriod[] {
  const start = partyRole(term, party);
  if (!start) return [];
  return [
    { role: start },
    ...changesFor(term, party).map((c) => ({
      role: c.role,
      from: c.date,
      ...(c.note !== undefined && { note: c.note }),
    })),
  ];
}

/** The party's role on `date` (YYYY-MM-DD): a change counts from its own date. */
export function partyRoleAt(term: TermRoles, party: string, date: string): Role | undefined {
  let role = partyRole(term, party);
  for (const c of changesFor(term, party)) {
    if (c.date <= date) role = c.role;
  }
  return role;
}

/** True when the party's role changed during the term. */
export function hasRoleChange(term: TermRoles, party: string): boolean {
  return partyRoleHistory(term, party).length > 1;
}

/**
 * "Stödparti, i opposition från den 7 juli 2021": each later role names the day it began.
 * Undefined when the role did not change, so the caller keeps its plain role label.
 */
export function roleHistoryText(term: TermRoles, party: string): string | undefined {
  const history = partyRoleHistory(term, party);
  if (history.length < 2) return undefined;
  const [first, ...rest] = history;
  let text = ROLE_LABELS[first!.role];
  for (const p of rest) text += `, ${ROLE_AFTER[p.role]} från den ${formatDate(p.from!)}`;
  return text;
}

/** "Stödparti, sedan opposition", for tight spots such as the period bar. */
export function roleHistoryShort(term: TermRoles, party: string): string | undefined {
  const history = partyRoleHistory(term, party);
  if (history.length < 2) return undefined;
  const [first, ...rest] = history;
  return [ROLE_LABELS[first!.role], ...rest.map((p) => ROLE_SHORT[p.role])].join(', sedan ');
}

function nameList(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} och ${names.at(-1)}`;
}

/** "gick Liberalerna i opposition", with plural agreement for "stödpartier". */
function changeClause(role: Role, parties: readonly string[]): string {
  const names = nameList(parties.map(partyName));
  switch (role) {
    case 'opposition':
      return `gick ${names} i opposition`;
    case 'government':
      return `gick ${names} in i regeringen`;
    case 'support':
      return `blev ${names} ${parties.length === 1 ? 'stödparti' : 'stödpartier'}`;
  }
}

/**
 * One sentence per date and new role, oldest first: "Den 7 juli 2021 gick Centerpartiet och
 * Liberalerna i opposition." Parties within a sentence follow the canonical party order.
 * `parties` limits the sentences to those parties (e.g. an agreement's signatories).
 */
export function roleChangeSentences(term: TermRoles, parties?: readonly string[]): string[] {
  const groups = new Map<string, { date: string; role: Role; parties: string[] }>();
  for (const c of term.role_changes ?? []) {
    if (parties && !parties.includes(c.party)) continue;
    const key = `${c.date}|${c.role}`;
    const g = groups.get(key) ?? { date: c.date, role: c.role, parties: [] };
    g.parties.push(c.party);
    groups.set(key, g);
  }
  const order = (p: string) => (PARTIES as readonly string[]).indexOf(p);
  return [...groups.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(
      (g) =>
        `Den ${formatDate(g.date)} ${changeClause(
          g.role,
          [...g.parties].sort((a, b) => order(a) - order(b)),
        )}.`,
    );
}
