"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useAccount, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { celo } from "wagmi/chains";
import { formatUnits } from "viem";
import { useGameStore } from "../lib/gameStore";
import { isMiniPay } from "../lib/minipay";
import { GDOLLAR_CONNECT_WALLET_DOCS, UBISCHEME_ABI, UBISCHEME_CONTRACT } from "../lib/gooddollar";
import { useGoodDollarStatus } from "../lib/useGoodDollarStatus";
import { isUserRejectedTx } from "../lib/txErrors";
import type { AirtimeView } from "../lib/airtimeShared";
import { VerifyButton } from "./VerifyButton";
import { VotePrompt, WelcomeAirtime } from "./ClaimFollowUps";

const LATER_KEY = "ao:first-steps-later:";
const ACCENT = "#00C58E";

// Never interrupt a match, a lobby handshake or the ops desk. Profile already
// carries the same steps in its G$ card, so the pop-up would only duplicate it.
const QUIET_PATHS = ["/gameplay", "/game-action", "/ready", "/join", "/create", "/tournament", "/ops", "/profile", "/agents", "/privacy", "/terms"];

const lagosDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());

/**
 * First steps on web, after the player's first match: verify with GoodDollar →
 * claim free G$ → collect the ₦100 welcome airtime, then the (locked) Action
 * Order vote.
 *
 * Deliberately NOT locked, unlike the vote. Verification is a face scan on a
 * third-party site that some players cannot complete, and claiming needs a
 * little CELO for gas — blocking play on either loses the player on day one.
 * "Later" snoozes it until the next Lagos day. Verifying redirects away and back
 * to this same page, where the pop-up reopens on the claim step.
 *
 * Shown while there is something left to do: never verified, or verified with
 * the welcome airtime still uncollected. Lapsed verification is ReverifyModal's.
 */
export function VerifyPromptModal() {
  const { address, isConnected } = useAccount();
  const pathname = usePathname() ?? "/";
  const playerName = useGameStore((s) => s.playerName);
  // No name required: the name prompt now also waits for the first match and
  // can be skipped, and the greeting copes without one.
  if (isMiniPay() || !isConnected || !address) return null;
  if (QUIET_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"))) return null;
  return <FirstStepsPrompt address={address} playerName={playerName ?? ""} />;
}

/**
 * The pop-up itself; the caller decides where it may appear. Shared with the
 * portrait UI. Waits until the player has finished a first match: a new player
 * plays before being sent off to a face scan on another site (web and portrait
 * both mark finish_match on the shared store).
 */
export function FirstStepsPrompt(props: { address: `0x${string}`; playerName: string }) {
  const finishedFirstMatch = useGameStore((s) => s.onboardingProgress.finish_match);
  if (!finishedFirstMatch) return null;
  return <FirstStepsPromptBody {...props} />;
}

function FirstStepsPromptBody({ address, playerName }: { address: `0x${string}`; playerName: string }) {
  const markOnboardingStep = useGameStore((s) => s.markOnboardingStep);
  const status = useGoodDollarStatus();
  const verified = status?.status === "verified";

  const [view, setView] = useState<AirtimeView | null | undefined>(undefined);
  const [snoozed, setSnoozed] = useState(true);
  const [ready, setReady] = useState(false);
  const [airtimeDone, setAirtimeDone] = useState(false);
  const [error, setError] = useState("");

  const { data: entitlement, refetch } = useReadContract({
    address: UBISCHEME_CONTRACT, abi: UBISCHEME_ABI, functionName: "checkEntitlement",
    args: [address], chainId: celo.id,
    query: { enabled: verified },
  });
  const { writeContract, data: txHash, isPending, error: claimError, reset } = useWriteContract();
  const { isLoading: isConfirming, isSuccess: claimedNow } = useWaitForTransactionReceipt({ hash: txHash });
  const claimed = claimedNow || entitlement === 0n;

  useEffect(() => { if (claimedNow) { void refetch(); markOnboardingStep("verify_claim"); } }, [claimedNow, refetch, markOnboardingStep]);
  useEffect(() => { if (claimError) setError(isUserRejectedTx(claimError) ? "Claim cancelled." : "Claim failed. You may need a little CELO for gas — try again from your Profile."); }, [claimError]);

  useEffect(() => {
    try { setSnoozed(window.localStorage.getItem(LATER_KEY + address.toLowerCase()) === lagosDay()); } catch { setSnoozed(false); }
    let cancelled = false;
    fetch(`/api/airtime?address=${address.toLowerCase()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() as Promise<AirtimeView> : null))
      .catch(() => null)
      .then((v) => { if (!cancelled) setView(v); });
    return () => { cancelled = true; };
  }, [address]);

  // Let the username modal finish its own close animation first.
  useEffect(() => {
    const t = window.setTimeout(() => setReady(true), 1200);
    return () => window.clearTimeout(t);
  }, []);

  if (!ready) return null;
  // undefined = chain or API read still in flight: never flash at a finished player.
  if (status === undefined || view === undefined) return null;

  const welcome = view?.welcome ?? null;
  const airtimePending = !!welcome && !welcome.claim && !airtimeDone;

  // Everything done in this pop-up: hand over to the vote (renders nothing if voted).
  if (verified && claimed && (airtimeDone || (!airtimePending && claimedNow))) return <VotePrompt address={address} />;

  const needed = status.status === "never" || (verified && airtimePending);
  if (!needed || snoozed) return null;
  if (verified && entitlement === undefined) return null;

  const later = () => {
    try { window.localStorage.setItem(LATER_KEY + address.toLowerCase(), lagosDay()); } catch {}
    setSnoozed(true);
  };

  const step = !verified ? 1 : !claimed ? 2 : 3;
  const busy = isPending || isConfirming;
  const amount = entitlement && entitlement > 0n ? parseFloat(formatUnits(entitlement, 18)).toFixed(0) : null;
  const ngn = welcome?.ngn ?? 100;

  const steps: { n: number; title: string; body: string }[] = [
    { n: 1, title: "Verify with GoodDollar", body: "A quick face scan, once. Lasts 6 months." },
    { n: 2, title: "Claim your free G$", body: amount ? `${amount} G$ waiting for you today.` : "Free G$, every single day." },
    ...(welcome ? [{ n: 3, title: `Collect ₦${ngn} airtime`, body: "Our welcome gift, once per GoodDollar account." }] : []),
  ];

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="ao-first-steps-title" style={{
      position: "fixed", inset: 0, zIndex: 320, padding: 20,
      backgroundColor: "rgba(5,5,16,0.88)", backdropFilter: "blur(4px)",
      display: "flex", alignItems: "center", justifyContent: "center",
    }}>
      <div style={{
        width: "min(430px, 92vw)", maxHeight: "92vh", overflowY: "auto",
        background: "linear-gradient(160deg, rgba(10,20,16,0.99), rgba(8,12,20,0.99))",
        border: `1.5px solid ${ACCENT}55`, borderRadius: 12, padding: "26px 26px 20px",
        fontFamily: "var(--font-space-grotesk), sans-serif", boxShadow: `0 0 40px ${ACCENT}22`,
      }}>
        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 2.5, color: ACCENT, textTransform: "uppercase", marginBottom: 8 }}>
          Step {Math.min(step, steps.length)} of {steps.length}
        </div>
        <h2 id="ao-first-steps-title" style={{ margin: 0, fontSize: 24, fontWeight: 900, color: "#fff", lineHeight: 1.2 }}>
          {step === 1 ? <>You&apos;re in{playerName ? `, ${playerName}` : ""} 👋</> : step === 2 ? "You're verified ✓" : "G$ claimed ✓"}
        </h2>
        <p style={{ margin: "8px 0 16px", fontSize: 14, color: "#94a3b8", lineHeight: 1.55 }}>
          {welcome
            ? <>Three quick steps to free <strong style={{ color: ACCENT }}>G$ every day</strong> and <strong style={{ color: "#fbbf24" }}>₦{ngn} airtime</strong> on us.</>
            : <>Two quick steps to free <strong style={{ color: ACCENT }}>G$ every day</strong>.</>}
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: 9, marginBottom: 18 }}>
          {steps.map(({ n, title, body }) => {
            const done = n < step;
            const active = n === step;
            return (
              <div key={n} style={{ display: "flex", alignItems: "center", gap: 11, opacity: done || active ? 1 : 0.45 }}>
                <div style={{
                  width: 26, height: 26, borderRadius: "50%", flexShrink: 0,
                  background: done ? ACCENT : `${ACCENT}22`, border: `1px solid ${ACCENT}${active || done ? "" : "66"}`,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  fontSize: 12, fontWeight: 900, color: done ? "#04150f" : ACCENT,
                }}>{done ? "✓" : n}</div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: done ? "#64748b" : "#e2e8f0", lineHeight: 1.3, textDecoration: done ? "line-through" : "none" }}>{title}</div>
                  <div style={{ fontSize: 11, color: "#64748b", lineHeight: 1.4 }}>{body}</div>
                </div>
              </div>
            );
          })}
        </div>

        {error && <div role="alert" style={{ fontSize: 12, color: "#f87171", marginBottom: 12, lineHeight: 1.4 }}>{error}</div>}

        <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
          {step === 1 && (
            <>
              <VerifyButton label="Verify with GoodDollar" onError={setError} style={{ width: "100%", padding: "13px 0", fontSize: 14 }} />
              {/* One verification per person: a second one is rejected as a duplicate. */}
              <p style={{ margin: 0, fontSize: 11, color: "#64748b", lineHeight: 1.5 }}>
                Already verified on another wallet?{" "}
                <a href={GDOLLAR_CONNECT_WALLET_DOCS} target="_blank" rel="noopener noreferrer" style={{ color: "#94a3b8", textDecoration: "underline" }}>
                  Link it to this one
                </a>{" "}instead.
              </p>
            </>
          )}
          {step === 2 && (
            <button
              disabled={busy}
              onClick={() => { setError(""); reset(); writeContract({ address: UBISCHEME_CONTRACT, abi: UBISCHEME_ABI, functionName: "claim", chainId: celo.id }); }}
              style={{
                width: "100%", padding: "13px 0", borderRadius: 8, border: "none", cursor: busy ? "wait" : "pointer",
                background: ACCENT, color: "#04150f", fontFamily: "inherit", fontSize: 14, fontWeight: 900,
                letterSpacing: 1.2, textTransform: "uppercase", opacity: busy ? 0.6 : 1,
              }}
            >
              {busy ? (isConfirming ? "Confirming…" : "Claiming…") : amount ? `Claim ${amount} G$` : "Claim G$"}
            </button>
          )}
          {step === 3 && <WelcomeAirtime address={address} onClaimed={() => setAirtimeDone(true)} />}
          <button onClick={later} style={{
            width: "100%", padding: "11px 0", borderRadius: 8, background: "transparent",
            border: "1px solid rgba(148,163,184,0.25)", color: "#94a3b8", fontFamily: "inherit",
            fontSize: 13, fontWeight: 700, letterSpacing: 0.5, cursor: "pointer",
          }}>
            Later
          </button>
        </div>

        <p style={{ margin: "12px 0 0", fontSize: 11, color: "#475569", textAlign: "center", lineHeight: 1.5 }}>
          You can always do this from your Profile.
        </p>
      </div>
    </div>
  );
}
