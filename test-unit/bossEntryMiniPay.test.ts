import assert from "node:assert/strict";
import test from "node:test";

// Until MiniPay whitelists MatchRegistry the wallet refuses recordMatch, so with
// NEXT_PUBLIC_MINIPAY_MATCH_RECORD unset a MiniPay player is never asked. The
// gate lives in bossEntryWillCharge, which every VS House and boss call site
// consults. The flag-on behaviour is in bossEntryMiniPayEnabled.test.ts.
process.env.NEXT_PUBLIC_BOSS_ONCHAIN_ENTRY = "true";
delete process.env.NEXT_PUBLIC_MINIPAY_MATCH_RECORD;
process.env.NEXT_PUBLIC_MATCH_REGISTRY = "0xe9d61b9a0cbb6ef53af1ad63a9e16ca33869f44d";

const { bossEntryWillCharge } = await import("../app/lib/bossEntry");
const ADDR = "0x0067378592a4d0ccc3146dba13137e21589921ed";

test("bossEntry: a MiniPay wallet is never asked to sign recordMatch", () => {
  assert.equal(bossEntryWillCharge(ADDR, true), false);
});

test("bossEntry: web still records, so the on-chain count keeps rising", () => {
  assert.equal(bossEntryWillCharge(ADDR, false), true);
});

test("bossEntry: no wallet, nothing to sign", () => {
  assert.equal(bossEntryWillCharge(undefined, false), false);
  assert.equal(bossEntryWillCharge(undefined, true), false);
});
