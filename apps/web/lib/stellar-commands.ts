// Commands people run themselves with the Stellar CLI. Centrava never holds a key (non-custodial),
// so a vault is always deployed with the person's own identity. The payment commands are the other way to
// do what the "Send test deposit" button does.
import type { Destination } from "@centrava/sdk/api";

type Network = Destination["network"];

/** stellar-cli's built-in network names. Mainnet has none here: these are testnet helpers. */
function cliNetwork(network: Network): "local" | "testnet" {
  if (network === "stellar:mainnet") throw new Error("test commands are never shown for mainnet");
  return network === "stellar:local" ? "local" : "testnet";
}

/**
 * Makes sure the identity exists and has play money. Both lines can be run again: the guides share
 * these identities, and `keys generate` alone refuses a name that is already there.
 */
function fundedIdentity(identity: string, network: string): string[] {
  return [
    `stellar keys address ${identity} >/dev/null 2>&1 || stellar keys generate ${identity}`,
    `stellar keys fund ${identity} --network ${network}`,
  ];
}

/** On a local network the reader runs Centrava, so they have the repository; elsewhere they may not. */
export function deployVaultCommands(network: Network): string {
  const name = cliNetwork(network);
  const local = name === "local";
  return [
    ...(local ? [] : ["git clone https://github.com/soumen0818/CENTRAVA.git centrava && cd centrava", "pnpm install"]),
    "pnpm contracts:build",
    ...fundedIdentity("vault-admin", name),
    ...(local
      ? [
          "# A new network has no XLM contract yet.",
          "# Error ExistingValue: it has one, continue.",
          `stellar contract asset deploy --asset native --source-account vault-admin --network ${name}`,
        ]
      : []),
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
    ...fundedIdentity("test-payer", name),
    `stellar contract invoke --id ${assetContract} --source-account test-payer --network ${name} -- transfer --from test-payer --to ${to} --amount ${oneUnit}`,
  ].join("\n");
}
