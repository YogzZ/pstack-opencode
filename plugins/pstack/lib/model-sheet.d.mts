export interface ParsedModelRef {
  readonly providerID: string;
  readonly id: string;
  readonly variant?: string;
}

export interface AvailableModelLike {
  readonly providerID: string;
  readonly id: string;
  readonly type?: string;
  readonly enabled?: boolean;
  readonly variants?: ReadonlyArray<{ readonly id: string }>;
}

export interface InvalidRoleEntry {
  readonly role: string;
  readonly value: string;
  readonly reason: string;
}

export function decodeSheetBytes(bytes: Buffer | Uint8Array): string | undefined;
export function splitSheetLines(text: string): string[];
export function readSheetText(file: string): string | undefined;
export function hasExactSheetLine(textOrLines: string | readonly string[] | undefined, line: string): boolean;
export function isSessionHookOff(textOrLines: string | readonly string[] | undefined): boolean;
export function parseModelRef(raw: string): ParsedModelRef | undefined;
export function isValidOpenCodeEntry(entry: string): boolean;
export function parseOpenCodeRoleSheet(
  textOrLines: string | readonly string[] | undefined,
  knownRoles: Iterable<string>,
): Map<string, string[]>;
export function validateOpenCodeRoles(
  roleMap: ReadonlyMap<string, readonly string[]>,
  availableModels: ReadonlyArray<AvailableModelLike> | undefined,
): { valid: Map<string, string[]>; invalid: InvalidRoleEntry[] };
export function renderOpenCodeOverrides(
  roleMap: ReadonlyMap<string, readonly string[]> | undefined,
  sourceLabel: string,
): string | undefined;
