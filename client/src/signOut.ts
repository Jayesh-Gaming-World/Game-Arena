// This flag contains no credentials. Native tokens stay in SecureStore until revocation.
import { PENDING_SIGN_OUT } from "./storageKeys.ts";
export { PENDING_SIGN_OUT };

type Storage = {
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export async function finishSignOut(
  storage: Storage,
  revoke: (signal: AbortSignal) => Promise<{ status: string }>,
  clearLocal: () => Promise<void>,
  timeoutMs = 12000,
) {
  await storage.setItem(PENDING_SIGN_OUT, "1");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const result = await revoke(controller.signal);
    if (result.status !== "signed_out") throw new Error("Unconfirmed logout");
  } finally {
    clearTimeout(timer);
  }
  // The server endpoint is idempotent, including after a lost acknowledgement.
  await clearLocal();
  await storage.removeItem(PENDING_SIGN_OUT);
}
