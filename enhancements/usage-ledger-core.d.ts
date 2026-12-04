export interface UsageLedgerModule {
  fields: string[];
  empty: () => Record<string, number>;
  add: (to: Record<string, number>, from: Record<string, number>) => Record<string, number>;
  day: (timestamp: number | string) => string;
  name: (model: string) => string;
  canonicalModel: (model: string) => { key: string; name: string };
  STANDARD_RATES: Record<string, unknown>;
  aggregate: (ledger: unknown) => Record<string, unknown>;
  validate: (ledger: unknown) => Record<string, unknown>;
  resolveRate: (model: string) => unknown;
}

declare const ledgerCore: UsageLedgerModule;
export default ledgerCore;
export const fields: UsageLedgerModule["fields"];
export const empty: UsageLedgerModule["empty"];
export const add: UsageLedgerModule["add"];
export const day: UsageLedgerModule["day"];
export const name: UsageLedgerModule["name"];
export const canonicalModel: UsageLedgerModule["canonicalModel"];
export const STANDARD_RATES: UsageLedgerModule["STANDARD_RATES"];
export const aggregate: UsageLedgerModule["aggregate"];
export const validate: UsageLedgerModule["validate"];
export const resolveRate: UsageLedgerModule["resolveRate"];
