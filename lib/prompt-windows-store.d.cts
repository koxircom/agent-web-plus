declare const store: {
  backup(dir: string, sessionId: string, sessionFile: string, content: string): void;
  recovery(dir: string): { session_id: string; session_file: string; content: string } | null;
  rows(dir: string): Array<{ requestId: string; record: unknown }>;
  read(dir: string, requestId: string): unknown | null;
  write(dir: string, requestId: string, record: unknown, initial: boolean): boolean;
};
export = store;
