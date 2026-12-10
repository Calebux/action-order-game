import assert from "node:assert/strict";
import test from "node:test";

// With NEXT_PUBLIC_MINIPAY_MATCH_RECORD on (after MiniPay whitelists
// MatchRegistry), a MiniPay player is asked to record a match at most once per
// UTC day, whatever they answered. The flags are read at import, so this lives
// in its own file (node --test runs each file in its own process).
process.env.NEXT_PUBLIC_BOSS_ONCHAIN_ENTRY = "true";
process.env.NEXT_PUBLIC_MINIPAY_MATCH_RECORD = "true";
process.env.NEXT_PUBLIC_MATCH_REGISTRY = "0xe9d61b9a0cbb6ef53af1ad63a9e16ca33869f44d";

const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  },
};

const { bossEntryWillCharge } = await import("../app/lib/bossEntry");
const ADDR = "0x0067378592a4d0ccc3146dba13137e21589921ed";
const key = `ao:mp-match-record:${ADDR}`;

test("bossEntry: MiniPay is asked when the flag is on and not asked today", () => {
  store.clear();
  assert.equal(bossEntryWillCharge(ADDR, true), true);
});

test("bossEntry: MiniPay is not asked twice on the same UTC day", () => {
  store.set(key, new Date().toISOString().slice(0, 10));
  assert.equal(bossEntryWillCharge(ADDR, true), false);
});

test("bossEntry: an ask from an earlier day does not block today", () => {
  store.set(key, "2000-01-01");
  assert.equal(bossEntryWillCharge(ADDR, true), true);
});

test("bossEntry: no wallet, nothing to sign, flag or not", () => {
  assert.equal(bossEntryWillCharge(undefined, true), false);
});
