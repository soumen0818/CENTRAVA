// Commands people run themselves with the Stellar CLI. Centrava never holds a key (non-custodial),
// so deploying a vault and paying are always done with the person's own identity.
import type { Destination } from "@centrava/sdk/api";

type Network = Destination["network"];

/** stellar-cli's built-in network names. Mainnet has none here: these are testnet helpers. */
function cliNetwork(network: Network): "local" | "testnet" {
  if (network === "stellar:mainnet") throw new Error("test commands are never shown for mainnet");
  return network === "stellar:local" ? "local" : "testnet";
}

export function deployVaultCommands(network: Network): string {
  const name = cliNetwork(network);
  return [
    "git clone https://github.com/soumen0818/CENTRAVA.git && cd CENTRAVA",
    "pnpm install && pnpm build && pnpm contracts:build",
    `stellar keys generate vault-admin --network ${name} --fund`,
    `pnpm stellar:deploy-vault --network ${name} --source vault-admin --allow-asset native`,
  ].join("\n");
}

export interface TestPayment {
  readonly network: Network;
  readonly assetContract: string;
  readonly decimals: number;
  readonly to: string;
}

/** Funds a throwaway payer with play money and sends exactly 1 unit of the asset. */
export function testPaymentCommands({ network, assetContract, decimals, to }: TestPayment): string {
  const name = cliNetwork(network);
  const oneUnit = (10n ** BigInt(decimals)).toString();
  return [
    `stellar keys generate test-payer --network ${name} --fund`,
    `stellar contract invoke --id ${assetContract} --source-account test-payer --network ${name} -- transfer --from test-payer --to ${to} --amount ${oneUnit}`,
  ].join("\n");
}
