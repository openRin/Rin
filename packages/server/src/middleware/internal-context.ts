import type { UserDTO } from "@openrin/contracts";
import type { RinDatabase } from "@openrin/db";

export interface InheritedInternalContext {
  user: UserDTO | null;
  authMode: "cookie" | "bearer" | "pat" | null;
  sessionId: string | null;
  db: RinDatabase;
  rawDb: D1Database;
}

const internalContextMap = new WeakMap<Request, InheritedInternalContext>();

export function attachInternalContext(request: Request, ctx: InheritedInternalContext): void {
  internalContextMap.set(request, ctx);
}

export function peekInternalContext(request: Request): InheritedInternalContext | undefined {
  return internalContextMap.get(request);
}
