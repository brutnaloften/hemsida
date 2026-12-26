import { cn } from '@/lib/utils';
import type { ROLES } from '@/schema/promise';

type Role = (typeof ROLES)[number];

/** Government and support parties get a filled chip, opposition a solid outline. No role (pending) gets a dashed outline. */
export function isFilledRole(role: Role | undefined): boolean {
  return role === 'government' || role === 'support';
}

/** Size classes, defined in globals.css (`.party-chip-*`). */
const SIZES = {
  inline: 'party-chip-inline',
  card: 'party-chip-card',
  board: 'party-chip-board',
  header: 'party-chip-header',
} as const;

interface Props extends React.HTMLAttributes<HTMLSpanElement> {
  /** Party code, e.g. "KD". Letters only, no party colours. */
  party: string;
  /**
   * The party's role in the selected term, from the term record, never from the party itself.
   * Undefined while the term's roles are pending: the chip then carries no role.
   */
  role?: Role | undefined;
  size?: keyof typeof SIZES;
  /**
   * The party name stands next to the chip. The letters are then drawn by CSS, so they are not
   * page text (search snippets would read "CCenterpartiet"), and a chip with a known role is
   * hidden from screen readers. A chip without a role stays announced.
   */
  decorative?: boolean;
}

/** Neutral letter chip in mono type; the role is the only thing that varies. */
export function PartyChip({ party, role, size = 'card', decorative, className, ...rest }: Props) {
  return (
    <span
      data-role={role}
      data-letters={decorative ? party : undefined}
      aria-hidden={decorative && role !== undefined ? true : undefined}
      {...(role === undefined
        ? { title: 'Roll ej fastställd', 'aria-label': `${party}, roll ej fastställd` }
        : {})}
      className={cn('party-chip', SIZES[size], role === undefined && 'border-dashed', className)}
      {...rest}
    >
      {decorative ? null : party}
    </span>
  );
}
