// P0-T03: create (if missing) and fund the spike identities on testnet, then print them.
import { IDENTITIES, type IdentityRole, NETWORK, publicKeyOf, server, stellarCli } from "./lib/config.ts";

function ensureIdentity(role: IdentityRole): string {
  const name = IDENTITIES[role];
  try {
    return publicKeyOf(role);
  } catch {
    stellarCli(["keys", "generate", name, "--network", NETWORK, "--fund"]);
    return publicKeyOf(role);
  }
}

async function ensureFunded(address: string): Promise<void> {
  try {
    await server.getAccount(address);
  } catch {
    await server.fundAddress(address);
  }
}

const health = await server.getHealth();
const network = await server.getNetwork();
console.log(`RPC health: ${health.status}; ledgers ${health.oldestLedger}..${health.latestLedger}`);
console.log(`Network: ${network.passphrase} (protocol ${network.protocolVersion})\n`);

for (const role of Object.keys(IDENTITIES) as IdentityRole[]) {
  const address = ensureIdentity(role);
  await ensureFunded(address);
  // Note: server.getAssetBalance(G..., Asset.native()) throws "Trustline for XLM:undefined" in
  // SDK 17.5.0 (recorded in the verification log), so read the account entry directly.
  const stroops = (await server.getAccountEntry(address)).balance.toString();
  console.log(`${role.padEnd(9)} ${address}  XLM(stroops)=${stroops}`);
}
