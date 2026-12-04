import { GoogleAuthProvider } from "firebase/auth";

export function googleProviderForAccountSelection() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return provider;
}

export function isPopupCancellation(code?: string) {
  return code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request";
}

export function googlePopupError(code: string | undefined, action: "sign-in" | "link") {
  switch (code) {
    case "auth/unauthorized-domain":
    case "auth/unauthorized-continue-uri":
      return "This site is not authorized for Google sign-in. Ask the operator to check Firebase Authorized domains.";
    case "auth/auth-domain-config-required":
    case "auth/invalid-oauth-client-id":
      return "Google sign-in is misconfigured. Ask the operator to check the Firebase auth domain and Google web OAuth client.";
    case "auth/operation-not-allowed":
      return "Google sign-in is unavailable. Ask the operator to check the Google provider in Firebase Authentication.";
    case "auth/web-storage-unsupported":
      return "The Google sign-in window could not access browser storage. Check this site's cookie settings or try another browser window.";
    case "auth/popup-blocked":
      return "Your browser blocked the Google window. Allow pop-ups for this site and try again.";
    case "auth/network-request-failed":
      return "A network error interrupted Google authentication. Check your connection and try again.";
    case "auth/too-many-requests":
      return "Too many Google authentication attempts. Wait and try again.";
    case "auth/account-exists-with-different-credential":
    case "auth/email-already-in-use":
      return action === "sign-in"
        ? "An account already uses this email. Use your existing sign-in method. If you are the owner, open Admin Accounts and choose Link Google account."
        : "Firebase found an existing account for this Google identity. Contact the operator to verify both accounts before making changes.";
    case "auth/credential-already-in-use":
      return "This Google account is already linked to another Firebase account. Contact the operator to verify both accounts before making changes.";
    case "auth/provider-already-linked":
      return "The owner account already has a Google provider. Reload Admin Accounts to check its status.";
    case "auth/requires-recent-login":
    case "auth/user-token-expired":
    case "auth/user-mismatch":
      return "Sign in again using your existing owner sign-in method, then retry linking Google.";
    default:
      return action === "link"
        ? "Google could not be linked. Try again or contact the operator."
        : "Google sign-in couldn't be completed. Try again or use your existing sign-in method.";
  }
}
