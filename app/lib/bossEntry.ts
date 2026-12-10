"use client";

import { useCallback } from "react";
import { encodeFunctionData } from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import { celo } from "wagmi/chains";
import { MATCH_REGISTRY, MATCH_REGISTRY_ABI, MATCH_REGISTRY_ACTIVE } from "./matchRegistry";
import { getMiniPayWriteOverrides, sendMiniPayNativeTransaction } from "./minipay";
import { friendlyTxError, isInsufficientFunds, NO_GAS_MESSAGE } from "./txErrors";

export const BOSS_ONCHAIN_ENTRY_ENABLED = process.env.NEXT_PUBLIC_BOSS_ONCHAIN_ENTRY === "true";

/**
 * MiniPay players record matches too, once MiniPay has whitelisted the
 * MatchRegistry contract. Off until then: a non-whitelisted call is refused by
 * the wallet, so turning this on early only shows players a failure.
 *
 * MiniPay pays the network fee in the player's stablecoin by itself (our USDT
 * pass payments go out without a feeCurrency and are charged in USDT), so the
 * call goes through sendMiniPayNativeTransaction, like every other MiniPay
 * write, rather than wagmi.
 */
export const MINIPAY_MATCH_RECORD_ENABLED = process.env.NEXT_PUBLIC_MINIPAY_MATCH_RECORD === "true";

// recordMatch uses ~30k gas; a fee paid in a stablecoin adds overhead on Celo.
// Same allowance as the MiniPay ERC-20 transfer path.
const MINIPAY_RECORD_GAS = 100_000n;

// At most one MiniPay prompt per player per UTC day. One transaction a week is
// what retention needs and one a day is plenty for activity; a wallet sheet
// before every game would cost more players than it records.
const miniPayAskedKey = (address: string) => `ao:mp-match-record:${address.toLowerCase()}`;
const utcDay = () => new Date().toISOString().slice(0, 10);

function miniPayAskedToday(address: string): boolean {
  if (typeof window === "undefined") return false;
  try { return window.localStorage.getItem(miniPayAskedKey(address)) === utcDay(); } catch { return false; }
}

function markMiniPayAsked(address: string): void {
  if (typeof window === "undefined") return;
  try { window.localStorage.setItem(miniPayAskedKey(address), utcDay()); } catch { /* storage off: may ask again */ }
}

const newMatchId = (address: string, difficulty: number) =>
  `vshouse:d${difficulty}:${address}:${Date.now()}:${Math.random().toString(36).slice(2)}`;

// MatchRegistry.recordMatch is ~30,000 gas and moves no money. This covers it
// several times over so a wallet is never walked into a revert it cannot read.
const MIN_GAS_WEI = 20_000_000_000_000_000n; // 0.02 CELO

export type BossEntryResult = {
  ok: boolean;
  skipped?: boolean;
  txHash?: `0x${string}`;
  error?: string;
  /** The wallet has no gas. The UI should point at support, not offer a retry. */
  needsFunding?: boolean;
};

/**
 * True when starting a boss run will prompt a wallet transaction, so the UI can
 * show a "confirm in wallet" step only when there is something to confirm.
 */
export function bossEntryWillCharge(address: string | undefined, isMiniPay: boolean): boolean {
  // MiniPay only once MiniPay has whitelisted MatchRegistry (the flag), and at
  // most once a day. Before the flag, a MiniPay wallet refuses the call, so it
  // could only fail; their matches still count on the leaderboard, in points
  // and in the bounty either way.
  if (isMiniPay) {
    return MINIPAY_MATCH_RECORD_ENABLED && !!address && MATCH_REGISTRY_ACTIVE && !miniPayAskedToday(address);
  }
  return BOSS_ONCHAIN_ENTRY_ENABLED && !!address && MATCH_REGISTRY_ACTIVE;
}

/**
 * Record a boss run on-chain, signed by the player.
 *
 * Uses MatchRegistry rather than the Arena. The Arena is a two-player wager
 * escrow: its tokens are allowlisted (USDT/USDC/USDm — not CELO), and
 * completeMatch requires two equal stakes and a winner who is one of the
 * stakers. A boss run has a single player against the AI, so an Arena entry
 * could never be settled — it would sit Active for 24 hours and then be
 * refundable. MatchRegistry is the contract built for this: it takes no
 * payment, needs no approval and no allowlist, keeps a per-player and global
 * count, and emits MatchRecorded for indexers.
 *
 * It has been deployed and wired since May but never fired once, because its
 * only call site required MiniPay AND a ranked match, and MiniPay players can
 * only reach VS House.
 */
/**
 * Record a VS House match that the player started WITHOUT going through the
 * create screen — rematch, new character, or the next opponent in a streak.
 *
 * Same contract call as `useBossOnchainEntry`, deliberately different in how it
 * fails. Creating a match is a decision the player just made, so it is worth
 * pausing on and telling them their wallet needs gas. A rematch is mid-flow:
 * they tapped a button expecting the next fight to start, and nothing about
 * recording it is worth a spinner, an error panel, or a single frame of delay.
 * So this never awaits, never surfaces an error, and never blocks the match —
 * a wallet with no gas simply goes unrecorded, exactly as it would have before.
 *
 * The difficulty rides in the match id so the on-chain record can distinguish a
 * boss run from an Easy warm-up, which the old hardcoded "boss:" prefix could
 * not — every VS House tier has always recorded under it.
 */
export function useVsHouseMatchRecorder() {
  const { writeContractAsync } = useWriteContract();

  return useCallback(
    (address: `0x${string}` | undefined, isMiniPayWallet: boolean, difficulty: number): void => {
      // Never MiniPay: a wallet sheet mid-flow is exactly what this path
      // avoids, and MiniPay queues requests serially, so an ignored sheet would
      // block the next real transaction. MiniPay records on the create screen.
      if (isMiniPayWallet) return;
      if (!bossEntryWillCharge(address, isMiniPayWallet) || !address) return;
      const matchId = newMatchId(address, difficulty);
      void writeContractAsync({
        address: MATCH_REGISTRY,
        abi: MATCH_REGISTRY_ABI,
        functionName: "recordMatch",
        args: [matchId],
        account: address,
        chainId: celo.id,
        ...getMiniPayWriteOverrides(),
      }).catch(() => {
        // Best-effort by design: an unfunded or rejecting wallet must never
        // interrupt play. The match still counts everywhere else.
      });
    },
    [writeContractAsync],
  );
}

export function useBossOnchainEntry() {
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient({ chainId: celo.id });

  return useCallback(
    async (address: `0x${string}` | undefined, isMiniPayWallet: boolean, difficulty = 3): Promise<BossEntryResult> => {
      if (!bossEntryWillCharge(address, isMiniPayWallet) || !address) {
        return { ok: true, skipped: true };
      }

      if (isMiniPayWallet) {
        // Asked once today whatever the answer: a player who declines is not
        // asked again before every game. Never blocks play, never shows the
        // CELO top-up panel (MiniPay pays the fee in a stablecoin). The create
        // screen only stops on needsFunding, so any failure here goes on to the game.
        markMiniPayAsked(address);
        try {
          const txHash = await sendMiniPayNativeTransaction({
            from: address,
            to: MATCH_REGISTRY,
            value: 0n,
            gas: MINIPAY_RECORD_GAS,
            data: encodeFunctionData({ abi: MATCH_REGISTRY_ABI, functionName: "recordMatch", args: [newMatchId(address, difficulty)] }),
          });
          return { ok: true, txHash };
        } catch (e) {
          return { ok: false, error: friendlyTxError(e, "Couldn't record the run — your game still counts.") };
        }
      }

      try {
        // Gas is native CELO, so an empty wallet is told to ask for a top-up
        // rather than handed a failure it can only retry into.
        if (publicClient) {
          const gas = await publicClient.getBalance({ address });
          if (gas < MIN_GAS_WEI) return { ok: false, needsFunding: true, error: NO_GAS_MESSAGE };
        }

        // Unique per run, so each entry is its own record. The tier is in the id
        // because this path has always fired for EVERY VS House difficulty, not
        // just the boss — the old flat "boss:" prefix made the on-chain record
        // read as though only boss runs existed.
        const matchId = newMatchId(address, difficulty);
        const txHash = await writeContractAsync({
          address: MATCH_REGISTRY,
          abi: MATCH_REGISTRY_ABI,
          functionName: "recordMatch",
          args: [matchId],
          account: address,
          chainId: celo.id,
          ...getMiniPayWriteOverrides(),
        });
        return { ok: true, txHash };
      } catch (e) {
        if (isInsufficientFunds(e)) return { ok: false, needsFunding: true, error: NO_GAS_MESSAGE };
        return { ok: false, error: friendlyTxError(e, "Couldn't record the run — please try again.") };
      }
    },
    [writeContractAsync, publicClient],
  );
}
