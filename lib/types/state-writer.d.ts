export declare const WRITER_FILE = ".writer-owner.json";
export interface StateWriterOwner {
    version: 1;
    token: string;
    pid: number;
    hostname: string;
    startedAt: string;
}
export declare function inspectStateWriter(root: string): StateWriterOwner | undefined;
/** Acquire before reading mutable state, and check again at direct write entrypoints. */
export declare function assertStateWriter(stateRoot: string): void;
/** Explicit offline recovery; no timeout, automatic stealing, or remote-PID guess. */
export declare function recoverStateWriter(stateRoot: string, expectedToken: string, confirmedStopped: boolean): string;
