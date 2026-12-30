export declare const ROOT: string;
export declare const COMPILER_EXTRA_INPUTS: readonly string[];
export declare const COMPILER_OUTPUTS: readonly string[];
export declare function compilerClosure(root?: string, exclude?: Iterable<string>): Promise<string[]>;
export declare function worldClosure(root?: string): Promise<string[]>;
export declare function isNonImportWorldInput(file: string): boolean;
export declare function isWorldAffected(changedFiles: Iterable<string>, root?: string): Promise<boolean>;
export declare function fingerprintLockfile(
  lockDoc: { packages?: Record<string, Record<string, unknown>> },
  rootPackages: Iterable<string>,
): string;
export declare function compilerPackages(root?: string): Promise<string[]>;
export declare function compilerToolchainFingerprint(root?: string): Promise<string>;
