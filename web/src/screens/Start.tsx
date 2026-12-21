import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { Icon } from "../icons";
import { ApiError } from "../lib/api";
import { canUsePasskey, hasDemoKeyHere, signIn, signUp } from "../lib/wallet";

const HANDLE = /^[a-z0-9_]{3,20}$/;

/** Sign up (a wallet is created for your passkey) or sign back in. */
export function Start() {
  const [q] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"signup" | "signin">(q.get("mode") === "signin" ? "signin" : "signup");
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const passkey = canUsePasskey();
  const next = q.get("next") || "/home";
  const clean = handle.trim().toLowerCase().replace(/^@/, "");
  const handleErr = handle && !HANDLE.test(clean) ? "Handles are 3 to 20 letters, numbers or underscores." : null;

  const done = async () => {
    await qc.invalidateQueries();
    nav(next, { replace: true });
  };

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    setBusy(true);
    try {
      await fn();
      await done();
    } catch (e) {
      // A cancelled device prompt isn't an error worth shouting about.
      const name = (e as Error)?.name;
      setErr(name === "NotAllowedError" || name === "AbortError" ? "Cancelled on your device. Try again when ready." : e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="screen on" data-screen="start">
      <div className="bar">
        <Link className="icon-btn" to="/" aria-label="Back">
          <Icon name="back" />
        </Link>
        <div className="grow">
          <h1>{mode === "signup" ? "Create your account" : "Welcome back"}</h1>
          <p>Stellar testnet · free test dollars</p>
        </div>
      </div>
      <div className="pad">
        {mode === "signup" ? (
          <div className="card" style={{ padding: 16 }}>
            <label className="field" style={{ marginTop: 0 }}>
              <span>Your handle</span>
              <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="e.g. tunde" autoComplete="username" autoCapitalize="none" maxLength={21} />
            </label>
            {handleErr && <p className="err">{handleErr}</p>}
            <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>
              Your device's passkey becomes your wallet: it signs every bet, and nobody else, us included, can move your money. You get $1,000 of free test
              dollars to start.
            </p>
            {passkey ? (
              <button className="btn primary block" style={{ marginTop: 16 }} type="button" disabled={busy || !HANDLE.test(clean)} onClick={() => run(() => signUp(clean, "passkey"))}>
                <Icon name="auth" />
                {busy ? "Confirm on your device…" : "Sign up with passkey"}
              </button>
            ) : (
              <p className="warn" style={{ marginTop: 14 }}>
                <Icon name="info" size={16} />
                <span>This browser doesn't support passkeys. Use the demo wallet, or open Banter Markets on your phone.</span>
              </p>
            )}
            <button className="btn ghost block" style={{ marginTop: 10 }} type="button" disabled={busy || !HANDLE.test(clean)} onClick={() => run(() => signUp(clean, "demo"))}>
              Use a demo wallet instead
            </button>
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              <span className="tag demo">Demo</span> A demo wallet keeps its key in this browser only.
            </p>
          </div>
        ) : (
          <div className="card" style={{ padding: 16 }}>
            <p className="muted" style={{ fontSize: 13.5 }}>
              Sign in with the passkey you signed up with{hasDemoKeyHere() ? ", or this browser's demo wallet" : ""}.
            </p>
            <button className="btn primary block" style={{ marginTop: 16 }} type="button" disabled={busy} onClick={() => run(() => signIn())}>
              <Icon name="auth" />
              {busy ? "Confirm on your device…" : "Sign in"}
            </button>
          </div>
        )}
        {err && (
          <p className="err" role="alert" style={{ marginTop: 12 }}>
            {err}
          </p>
        )}
        <p className="muted" style={{ fontSize: 13, marginTop: 16, textAlign: "center" }}>
          {mode === "signup" ? (
            <>
              Already have an account?{" "}
              <button type="button" className="link" onClick={() => setMode("signin")}>
                Sign in
              </button>
            </>
          ) : (
            <>
              New here?{" "}
              <button type="button" className="link" onClick={() => setMode("signup")}>
                Create an account
              </button>
            </>
          )}
        </p>
      </div>
    </section>
  );
}

