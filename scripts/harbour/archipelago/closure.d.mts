export declare const ROOT: string;
export declare const COMPILER_EXTRA_INPUTS: readonly string[];
export declare function compilerClosure(root?: string, exclude?: Iterable<string>): Promise<string[]>;
export declare function worldClosure(root?: string): Promise<string[]>;
export declare function isNonImportWorldInput(file: string): boolean;
export declare function isWorldAffected(changedFiles: Iterable<string>, root?: string): Promise<boolean>;
