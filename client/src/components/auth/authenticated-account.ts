import { createContext, useContext } from "react";

export const AuthenticatedAccount = createContext<string | null>(null);
export const AUTH_ACCOUNT_CHANGED_KEY = "hoi4:auth-account-changed";

export function notifyAuthAccountChanged() {
  try {
    // A notification only. The account identity comes from the server.
    localStorage.setItem(AUTH_ACCOUNT_CHANGED_KEY, crypto.randomUUID());
  } catch {
    // The batch request binding still applies when browser storage is disabled.
  }
}

export function useAuthenticatedAccountId() {
  return useContext(AuthenticatedAccount);
}
