export declare function writeFileAtomic(path: string, text: string): Promise<void>;
export declare function writeFileAtomicSync(path: string, text: string): void;
export declare function serialize<T>(key: string, task: () => Promise<T> | T): Promise<T>;
