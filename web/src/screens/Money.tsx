import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { HIDDEN, Naira, Sheet, TxLink, copy, useBalanceHidden } from "../components";
import { Icon } from "../icons";
import { ApiError, api, type Prepared } from "../lib/api";
import { keys, useBalance, useConfig, useMe } from "../lib/data";
import { formatUsd, parseAmount, toInput } from "../lib/money";
import { checkWithdrawEntries, signEntries } from "../lib/sign";
import { signerFor } from "../lib/wallet";

export type MoneyPane = "add" | "withdraw" | "receive";
type Done = { title: string; line: string; tx?: string };

const STELLAR_ADDR = /^[GC][A-Z2-7]{55}$/;

function hoursUntil(iso: string) {
  const h = Math.ceil((Date.parse(iso) - Date.now()) / 3_600_000);
  return h <= 1 ? "under an hour" : `${h}h`;
}

/** Add money (free test dollars, once a day), withdraw to any Stellar address, or receive. */
export function MoneySheet({ pane, onClose, onPane }: { pane: MoneyPane | null; onClose: () => void; onPane: (p: MoneyPane) => void }) {
  const [done, setDone] = useState<Done | null>(null);
  const close = () => {
    setDone(null);
    onClose();
  };
  return (
    <Sheet open={!!pane} onClose={close} labelledBy="money-title">
      {done ? (
        <div className="done">
          <div className="ok">
            <Icon name="check" size={26} />
          </div>
          <h2>{done.title}</h2>
          <p>{done.line}</p>
          {done.tx && (
            <p style={{ marginTop: 8 }}>
              <TxLink href={done.tx} />
            </p>
          )}
          <button className="btn ghost block" style={{ marginTop: 16 }} type="button" onClick={close}>
            Done
          </button>
        </div>
      ) : pane === "add" ? (
        <AddMoney onDone={setDone} onReceive={() => onPane("receive")} />
      ) : pane === "withdraw" ? (
        <Withdraw onDone={setDone} />
      ) : pane === "receive" ? (
        <Receive />
      ) : null}
    </Sheet>
  );
}

function AddMoney({ onDone, onReceive }: { onDone: (d: Done) => void; onReceive: () => void }) {
  const me = useMe();
  const cfg = useConfig();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const next = me.data?.faucetNextAt;
  const claim = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ hash: string }>("/faucet", { body: {} });
      await Promise.all([qc.invalidateQueries({ queryKey: keys.balance }), qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: keys.ledger })]);
      onDone({ title: "$1,000.00 added", line: "Free test dollars are in your account.", tx: cfg.data ? cfg.data.explorer + r.hash : undefined });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't add test dollars. Try again.");
      qc.invalidateQueries({ queryKey: keys.me });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="mk-q" id="money-title" style={{ fontSize: 20 }}>
        Add money
      </div>
      <p className="muted" style={{ fontSize: 13, marginTop: 2 }}>
        Banter runs on Stellar testnet, so money here is free test dollars.
      </p>
      <div className="opts">
        <button className="opt" type="button" onClick={claim} disabled={busy || !!next}>
          <span className="crest" style={{ background: "var(--yes-soft)", color: "var(--yes)" }}>
            <Icon name="plus" />
          </span>
          <span className="grow">
            <b>Free test dollars</b>
            <p>{busy ? "Sending test dollars…" : next ? `Next free top-up in ${hoursUntil(next)}.` : "Get $1,000 test USD. Once a day."}</p>
          </span>
          <Icon name="chev" />
        </button>
        <button className="opt" type="button" onClick={onReceive}>
          <span className="crest" style={{ background: "var(--brand-soft)", color: "var(--brand)" }}>
            <Icon name="down" />
          </span>
          <span className="grow">
            <b>Deposit from a Stellar wallet</b>
            <p>Send test USD to your account address.</p>
          </span>
          <Icon name="chev" />
        </button>
        <button className="opt" type="button" disabled>
          <span className="crest" style={{ background: "var(--sunk)", color: "var(--mute)" }}>
            <Icon name="bank" />
          </span>
          <span className="grow">
            <b>Bank transfer in naira</b>
            <p>After launch, with a licensed payment partner.</p>
          </span>
          <span className="tag demo">Later</span>
        </button>
      </div>
      {err && <p className="err">{err}</p>}
    </>
  );
}

function Receive() {
  const me = useMe();
  const addr = me.data?.user.accountAddress ?? "";
  return (
    <>
      <div className="mk-q" id="money-title" style={{ fontSize: 20 }}>
        Receive
      </div>
      <p className="muted" style={{ fontSize: 13, marginTop: 2 }}>
        Send test USD on Stellar testnet to this address.
      </p>
      <div className="addr-box">
        <span>{addr}</span>
      </div>
      <button className="btn ghost block" style={{ marginTop: 12 }} type="button" onClick={() => copy(addr, "Address")}>
        <Icon name="copy" />
        Copy address
      </button>
      <div className="warn" style={{ marginTop: 12 }}>
        <Icon name="info" size={16} />
        <span>Testnet only. Never send real money to this address.</span>
      </div>
    </>
  );
}

function Withdraw({ onDone }: { onDone: (d: Done) => void }) {
  const me = useMe();
  const bal = useBalance();
  const cfg = useConfig();
  const qc = useQueryClient();
  const [hidden] = useBalanceHidden();
  const [amount, setAmount] = useState("20");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const parsed = parseAmount(amount);
  const stroops = "stroops" in parsed ? parsed.stroops : 0n;
  const left = me.data ? BigInt(me.data.leftToday) : 0n;
  const dest = to.trim();
  let problem: string | null = "error" in parsed ? parsed.error : null;
  if (!problem && bal.data !== undefined && stroops > bal.data) problem = `That's more than your balance (${formatUsd(bal.data)}).`;
  if (!problem && stroops > left) problem = `That would pass your daily limit. ${formatUsd(left)} left today.`;
  if (!problem && dest && !STELLAR_ADDR.test(dest)) problem = "That doesn't look like a Stellar address. It starts with G or C and has 56 characters.";
  if (!problem && dest && dest === me.data?.user.accountAddress) problem = "That's your own Banter address.";

  const go = async () => {
    if (!me.data || !cfg.data) return;
    setBusy(true);
    setErr(null);
    try {
      const p = await api<Prepared>("/wallet/withdraw/prepare", { body: { to: dest, amount: stroops.toString() } });
      const entries = checkWithdrawEntries(p.authEntries, { account: me.data.user.accountAddress, token: cfg.data.token, to: dest, amount: stroops });
      const signedAuth = await signEntries(entries, me.data.user.accountAddress, signerFor(me.data.user), p.expirationLedger);
      const r = await api<{ hash: string }>("/wallet/withdraw/submit", { body: { signedAuth, invocation: p.invocation } });
      await Promise.all([qc.invalidateQueries({ queryKey: keys.balance }), qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: keys.ledger })]);
      onDone({ title: `${formatUsd(stroops)} sent`, line: `On its way to ${dest.slice(0, 4)}…${dest.slice(-4)}.`, tx: cfg.data.explorer + r.hash });
    } catch (e) {
      const name = (e as Error)?.name;
      setErr(name === "NotAllowedError" ? "Cancelled on your device. Nothing was sent." : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mk-q" id="money-title" style={{ fontSize: 20 }}>
        Withdraw
      </div>
      <p className="muted" style={{ fontSize: 13, marginTop: 2 }}>
        Send test USD from your Banter account to any Stellar address.
      </p>
      <label className="amt">
        <span>$</span>
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount to withdraw" />
      </label>
      {stroops > 0n && <Naira stroops={stroops} className="ngn w-ngn" />}
      <div className="quick">
        {[50n, 100n, 500n].map((d) => (
          <button key={String(d)} type="button" onClick={() => setAmount(String(d))}>
            ${String(d)}
          </button>
        ))}
        <button type="button" onClick={() => bal.data !== undefined && setAmount(toInput(bal.data < left ? bal.data : left))}>
          Max
        </button>
      </div>
      <label className="field">
        <span>To Stellar address</span>
        <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="G... or C..." autoComplete="off" spellCheck={false} style={{ fontFamily: "var(--mono)" }} />
      </label>
      <div className="facts">
        <div>
          <span>Network fee</span>
          <b>Paid by Banter</b>
        </div>
        <div>
          <span>Arrives in</span>
          <b>About 5 seconds</b>
        </div>
        <div>
          <span>Balance after</span>
          <b>{hidden ? HIDDEN : bal.data !== undefined ? formatUsd(bal.data - stroops > 0n ? bal.data - stroops : 0n) : "…"}</b>
        </div>
      </div>
      {(problem || err) && (
        <p className="err" role="alert">
          {problem ?? err}
        </p>
      )}
      <button className="btn primary block" style={{ marginTop: 16 }} type="button" disabled={busy || !!problem || !dest || stroops <= 0n} onClick={go}>
        <Icon name="auth" />
        {busy ? "Confirm on your device…" : "Withdraw"}
      </button>
    </>
  );
}
