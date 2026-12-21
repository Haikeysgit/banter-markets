import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { Icon } from "../icons";
import { ApiError } from "../lib/api";
import { canUsePasskey, hasDemoKeyHere, signIn, signUp } from "../lib/wallet";

const HANDLE = /^[a-z0-9_]{3,20}$/;

/**
 * Sign up in one step, like any good app: pick a handle, confirm with the phone's own lock (the
 * passkey becomes your wallet), and you're in with $1,000 of test dollars. Signing in is one tap.
 */
export function Start() {
  const [q] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"signup" | "signin">(q.get("mode") === "signin" ? "signin" : "signup");
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [welcome, setWelcome] = useState<string | null>(null);
  const passkey = canUsePasskey();
  const next = q.get("next") || "/home";
  const clean = handle.trim().toLowerCase().replace(/^@/, "");
  const handleErr = handle && !HANDLE.test(clean) ? "Use 3 to 20 letters, numbers or underscores." : null;

  const finish = async () => {
    await qc.invalidateQueries();
    nav(next, { replace: true });
  };

  const run = async (fn: () => Promise<unknown>, after: "welcome" | "go") => {
    setErr(null);
    setBusy(true);
    try {
      await fn();
      if (after === "welcome") setWelcome(clean);
      else await finish();
    } catch (e) {
      const name = (e as Error)?.name;
      setErr(name === "NotAllowedError" || name === "AbortError" ? "Cancelled on your phone. Try again when you're ready." : e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (welcome) {
    return (
      <section className="screen on start" data-screen="start">
        <div className="start-box">
          <div className="done">
            <div className="ok">
              <Icon name="check" size={26} />
            </div>
            <h2>You're in, @{welcome}.</h2>
            <p>$1,000 of free test dollars are in your account. Start a circle, invite your friends, and settle your first argument.</p>
          </div>
          <button className="btn primary block" style={{ marginTop: 18 }} type="button" onClick={finish}>
            Let's go
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="screen on start" data-screen="start">
      <div className="start-box">
        <Link className="wordmark" to="/" style={{ marginBottom: 22 }}>
          <span className="mark">
            <Icon name="mark" />
          </span>
          Banter Markets
        </Link>

        {mode === "signup" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (HANDLE.test(clean)) run(() => signUp(clean, passkey ? "passkey" : "demo"), "welcome");
            }}
          >
            <h1 className="start-h">Pick your handle</h1>
            <p className="muted start-p">It's how your friends see you in circles.</p>
            <label className="field">
              <span>Handle</span>
              <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="e.g. tunde" autoComplete="username" autoCapitalize="none" autoFocus maxLength={21} />
            </label>
            {handleErr && <p className="err">{handleErr}</p>}
            <button className="btn primary block" style={{ marginTop: 16 }} type="submit" disabled={busy || !HANDLE.test(clean)}>
              {passkey && <Icon name="auth" />}
              {busy ? "Check your phone…" : "Continue"}
            </button>
            <p className="muted start-note">
              {passkey
                ? "No password. Your phone's own lock confirms it's you, and keeps your money yours."
                : "This browser can't use a passkey, so you'll get a demo wallet kept in this browser."}
            </p>
          </form>
        ) : (
          <>
            <h1 className="start-h">Welcome back</h1>
            <p className="muted start-p">Unlock with your phone, the same way you signed up.</p>
            <button className="btn primary block" style={{ marginTop: 18 }} type="button" disabled={busy} onClick={() => run(() => signIn(), "go")}>
              <Icon name="auth" />
              {busy ? "Check your phone…" : "Log in"}
            </button>
            {hasDemoKeyHere() && <p className="muted start-note">This browser's demo wallet signs you in too.</p>}
          </>
        )}

        {err && (
          <p className="err" role="alert" style={{ marginTop: 12 }}>
            {err}
          </p>
        )}

        <p className="muted start-switch">
          {mode === "signup" ? (
            <>
              Already have an account?{" "}
              <button type="button" className="link" onClick={() => setMode("signin")}>
                Log in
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
        {mode === "signup" && passkey && (
          <p className="start-demo">
            <button type="button" className="link" disabled={busy || !HANDLE.test(clean)} onClick={() => run(() => signUp(clean, "demo"), "welcome")}>
              Try with a demo wallet instead
            </button>
          </p>
        )}
      </div>
    </section>
  );
}
