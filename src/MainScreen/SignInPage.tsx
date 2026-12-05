import React, { useEffect, useState } from "react";
import {
  OAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
} from "firebase/auth";
import { useNavigate } from "react-router-dom";
import { auth } from "../Firebase/firebase";
import {
  googlePopupError,
  googleProviderForAccountSelection,
  isPopupCancellation,
} from "../Firebase/googleAuth";
import { apiGet } from "../api/client";
import "./SignInForm.css";

type SignInError = { code?: string };

function friendlySignInError(error: SignInError): string {
  switch (error.code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Email or password is incorrect.";
    case "auth/too-many-requests":
      return "Too many sign-in attempts. Please wait and try again.";
    case "auth/network-request-failed":
      return "A network error prevented sign-in. Check your connection and try again.";
    case "auth/popup-blocked":
      return "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.";
    default:
      return "Sign-in couldn't be completed. Check your details or try another sign-in method.";
  }
}

const SignInPage: React.FC = () => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    let sessionCheck = 0;
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      const check = ++sessionCheck;
      if (!user) return;

      // Firebase authenticates identity; the API's owner UID and current
      // database grant checks remain authoritative for every protected request.
      apiGet<{ role?: string }>("/admin/session")
        .then((session) => {
          if (check !== sessionCheck) return;
          if (session?.role === "owner" || session?.role === "admin") {
            navigate("/admin", { state: { user: user.email } });
          } else {
            setErrorMessage("Admin access could not be verified. Please try again later.");
          }
        })
        .catch((error: { status?: number }) => {
          if (check !== sessionCheck) return;
          if (error.status === 403) {
            setErrorMessage("This account does not have admin access. Contact the admin owner.");
          } else {
            setErrorMessage("Admin access could not be verified. Please try again later.");
          }
        });
    });
    return () => {
      sessionCheck++;
      unsubscribe();
    };
  }, [navigate]);

  const beginSignIn = async (signIn: () => Promise<unknown>, method?: "google") => {
    setErrorMessage("");
    setStatusMessage("");
    setIsSubmitting(true);
    try {
      await signIn();
    } catch (error) {
      const code = (error as SignInError)?.code;
      if (isPopupCancellation(code)) {
        setStatusMessage("Sign-in was canceled. You can try again.");
      } else {
        setErrorMessage(
          method === "google" ? googlePopupError(code, "sign-in") : friendlySignInError({ code }),
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void beginSignIn(() => signInWithEmailAndPassword(auth, email, password));
  };

  const handleGoogleSignIn = () =>
    void beginSignIn(() => signInWithPopup(auth, googleProviderForAccountSelection()), "google");

  const handleAppleSignIn = () =>
    void beginSignIn(() => {
      const provider = new OAuthProvider("apple.com");
      provider.addScope("email");
      provider.addScope("name");
      return signInWithPopup(auth, provider);
    });

  return (
    <main className="Main">
      <section className="SignInContainer" aria-labelledby="signin-title">
        <h1 className="Title" id="signin-title">
          Admin Sign In
        </h1>
        <div className="ProviderSignIn">
          <button type="button" onClick={handleGoogleSignIn} disabled={isSubmitting}>
            Continue with Google
          </button>
          <button type="button" onClick={handleAppleSignIn} disabled={isSubmitting}>
            Continue with Apple
          </button>
        </div>
        <p className="SignInDivider">or use email and password</p>
        <form className="SignInForm" onSubmit={handleSubmit}>
          <label className="Email" htmlFor="signin-email">
            Email:
            <input
              id="signin-email"
              type="email"
              name="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label className="Password" htmlFor="signin-password">
            Password:
            <input
              id="signin-password"
              type="password"
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          <div className="SignInButton">
            <input type="submit" value="Sign In" disabled={isSubmitting} />
          </div>
        </form>
        <p>
          Owner using Google for the first time? Sign in with your existing method, then link Google
          in Admin Accounts.
        </p>
        {isSubmitting && <p role="status">Signing in…</p>}
        {errorMessage && (
          <p className="ErrorMessage" role="alert">
            {errorMessage}
          </p>
        )}
        {statusMessage && <p role="status">{statusMessage}</p>}
      </section>
    </main>
  );
};

export default SignInPage;
