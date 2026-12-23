/** Valid time is UTC milliseconds. Knowledge time is a graph revision. Both are half-open. */
export const OPEN = Number.MAX_SAFE_INTEGER;
export type Value = { entity: string } | { scalar: string | boolean | number };
export type Evidence = {
  document?: {
    stage: string;
    index: number;
    chunks: number[];
    model: string;
    reviewer?: string;
    subjectMention: string;
    objectMention?: string;
  };
  observation: string;
  source: string;
  revision: string;
  digest: string;
  start: number;
  end: number;
  quote: string;
};
export type Change = {
  subject: string;
  predicate: string;
  value: Value;
  qualifiers: Record<string, string>;
  negative: boolean;
  scope: string;
  authority: number;
  action: "assert" | "replace" | "retract";
  from: number;
  to: number;
  slot: string; // scope-independent, includes value for set predicates
  fact: string; // scope-independent semantic identity
  evidence: Evidence[];
  catalog: number;
  text: string;
};
export type IdentityProof = Pick<
  Change,
  "subject" | "predicate" | "value" | "qualifiers" | "scope" | "evidence"
> & { id: string };
export type Version = Change & {
  id: string;
  knownFrom: number;
  knownTo: number;
  identity?: { originalSubject: string; originalValue: Value; links: IdentityProof[] };
};
/** Competing winners share a segment. Exclude suppressed and withdrawn claims. */
export type Segment = { from: number; to: number; version: Version; disputed: boolean };
export type Extraction = {
  subject: string;
  predicate: string;
  value: Value;
  negative: boolean;
  validFrom: string | null;
  validTo: string | null;
  start: number;
  end: number;
  quote: string;
};
export interface Inference {
  extract(text: string, predicates: string[]): Promise<Extraction[]>;
  embed(texts: string[], role?: "query" | "document"): Promise<number[][]>;
}
