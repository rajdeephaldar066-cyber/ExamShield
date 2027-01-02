"use client";

import React, { useEffect, useState } from "react";
import { controlPlaneApiUrl } from "@/lib/control-plane";

const LOGIN_ERRORS: Record<string, string> = {
  device_limit_reached:
    "This Google account is already signed in on two browser devices. Sign out from one of those browsers, then try again. Your existing sessions have not been disconnected.",
  google_auth_failed:
    "Google sign-in could not be completed. Please try again.",
  session_expired:
    "Your ExamShield session expired before the sign-in process finished. Please sign in again.",
};

export default function LoginPage() {
  const [error, setError] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("error") || "";
    setError(
      LOGIN_ERRORS[code] ||
        (code ? "Sign-in could not be completed. Please try again." : "")
    );
  }, []);

  const startGoogleSignIn = () => {
    const target = new URL(controlPlaneApiUrl("/api/auth/google/start"));
    target.searchParams.set("return_to", "/");
    window.location.assign(target.toString());
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12">
      <div className="w-full max-w-md rounded-3xl border border-white/10 bg-white p-8 shadow-2xl">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600 text-sm font-bold text-white">
            ES
          </span>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-indigo-600">
              ExamShield
            </p>
            <h1 className="text-xl font-bold tracking-tight text-slate-950">
              Sign in to your account
            </h1>
          </div>
        </div>

        <p className="mt-5 text-sm leading-6 text-slate-600">
          Use your Google account to access your ExamShield workspaces.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950"
          >
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={startGoogleSignIn}
          className="mt-7 flex w-full items-center justify-center gap-3 rounded-xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
        >
          <svg aria-hidden="true" viewBox="0 0 48 48" className="h-5 w-5">
            <path fill="#FFC107" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.8 6.1-15Z" />
            <path fill="#FF3D00" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.3A20 20 0 0 0 24 44Z" />
            <path fill="#4CAF50" d="M12.6 27.6a12 12 0 0 1 0-7.2v-5.3H5.8a20 20 0 0 0 0 17.8l6.8-5.3Z" />
            <path fill="#1976D2" d="M24 11.9c3 0 5.7 1 7.8 3.1l5.8-5.8C34.1 6 29.5 4 24 4A20 20 0 0 0 5.8 15.1l6.8 5.3c1.6-4.8 6.1-8.5 11.4-8.5Z" />
          </svg>
          Continue with Google
        </button>

        <p className="mt-6 text-center text-xs leading-5 text-slate-500">
          ExamShield allows up to two active browser devices per Google account.
          Repeated sign-in from the same browser does not use another device slot.
        </p>
      </div>
    </main>
  );
}
