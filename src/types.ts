export type OwnerId = 'lerato' | 'jonas' | 'priya' | 'tom';

export interface OwnerDef {
  id: OwnerId;
  name: string;
  dir: string;
  /** normalised LinkedIn id, e.g. linkedin.com/in/tom-okafor */
  url: string;
}

export const OWNERS: OwnerDef[] = [
  { id: 'lerato', name: 'Lerato Mokoena', dir: 'lerato_mokoena_linkedin_export', url: 'linkedin.com/in/lerato-mokoena' },
  { id: 'jonas', name: 'Jonas Weber', dir: 'jonas_weber_linkedin_export', url: 'linkedin.com/in/jonas-weber' },
  { id: 'priya', name: 'Priya Nair', dir: 'priya_nair_linkedin_export', url: 'linkedin.com/in/priya-nair' },
  { id: 'tom', name: 'Tom Okafor', dir: 'tom_okafor_linkedin_export', url: 'linkedin.com/in/tom-okafor' },
];

export interface Experience {
  company: string;
  title: string;
  /** YYYY-MM */
  start: string | null;
  /** YYYY-MM, null = current */
  end: string | null;
  location: string | null;
}

export interface MessageStats {
  total: number;
  sent: number; // by the owner
  received: number; // by the other person
  conversations: number;
  firstAt: string | null;
  lastAt: string | null;
}

export interface Edge {
  owner: OwnerId;
  /** ISO date from Connections.csv, null if not a LinkedIn connection of this owner */
  connectedOn: string | null;
  messages: MessageStats;
  google: { note: string | null; label: string } | null;
}

export interface Snapshot {
  owner: OwnerId;
  company: string;
  title: string;
}

export interface Person {
  /** normalised linkedin url, or google:<slug> for off-LinkedIn contacts */
  id: string;
  name: string;
  rawNames: string[];
  isOwner: boolean;
  headline: string | null;
  company: string;
  title: string;
  /** where company/title came from */
  roleSource: 'enrichment' | 'csv' | 'google' | 'profile' | 'none';
  city: string | null;
  country: string | null;
  locationRaw: string | null;
  about: string | null;
  experience: Experience[];
  education: string[];
  skills: string[];
  enriched: boolean;
  /** enrichment fetched_at is after "today": current role is not trusted */
  enrichmentSuspect: boolean;
  enrichedAt: string | null;
  email: string | null;
  snapshots: Snapshot[];
  conflicts: string[];
  edges: Edge[];
}

export interface LogEntry {
  type: string;
  owner: string;
  id: string;
  detail: string;
}
