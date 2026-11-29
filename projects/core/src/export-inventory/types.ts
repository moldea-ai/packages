import type { IExportLineRange } from '../binding-coverage/index.js';

// syntax-only runtime export inventory; no AST or source bodies escape
export type IExportInventory =
  | { kind: 'parsed'; ranges: ReadonlyMap<string, IExportLineRange>; complete: boolean }
  | {
      kind: 'not-checked';
      reason: 'unparseable-source' | 'resource-limit' | 'unsupported-file-type';
    };
