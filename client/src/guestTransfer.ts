// Guest AC (Arena Currency) and sign-in.
//
// The server decides whether guest AC transfers: it moves the guest wallet's AC into the
// account only when the sign-in creates a brand-new account for the first time. Signing back
// into an existing Google or Facebook account never moves guest AC. The client only tells the
// server which guest wallet is on this device (X-Guest-Id) and then loads the account wallet
// from the server; it never sends or merges a guest balance itself.

/** Header that names this device's guest wallet on a sign-in request. */
export function guestSignInHeaders(guestId: string | null | undefined): Record<string, string> {
  const cleaned = (guestId ?? "").trim();
  return cleaned ? { "X-Guest-Id": cleaned } : {};
}

export type GuestTransferResult = {
  new_account?: boolean;
  guest_ac_transferred?: number;
};

/**
 * AC the server moved from the guest wallet into a brand-new account.
 * Always 0 for an existing account, even if a response claimed otherwise.
 */
export function transferredGuestAc(result: GuestTransferResult | null | undefined): number {
  if (!result || result.new_account !== true) {
    return 0;
  }
  const amount = result.guest_ac_transferred;
  return typeof amount === "number" && Number.isFinite(amount) && amount > 0 ? Math.floor(amount) : 0;
}

/** Short notice for the player after sign-in, or "" when nothing was transferred. */
export function guestTransferNotice(result: GuestTransferResult | null | undefined): string {
  const amount = transferredGuestAc(result);
  if (amount <= 0) {
    return "";
  }
  return amount === 1
    ? "Your 1 guest AC moved into your new account."
    : "Your " + amount + " guest AC moved into your new account.";
}
