// Golden SAC contract IDs (P3-T04). Derivation is pure, so these never change for a network; a
// failure here means the SDK started deriving differently.
//
// Sources:
// - "testnet": deployed and checked on-chain in the P0 spike (spikes/p0-protocol-proof/fixtures/
//   p0-t04-sac-ids.json: derived == deployed, executable = contractExecutableStellarAsset)
// - "local":   deployed with `stellar contract asset deploy` (stellar-cli 30.0.1) on the local
//              quickstart network; the CLI returned this ID and contractExecutableKind reported
//              `stellar_asset` (verification log V41)
// - "derived": computed by @stellar/stellar-sdk 17.5.0 and by the independent re-implementation of
//   the hash in stellar-asset-contract.test.ts, which agree. Mainnet values are only derived
//   strings for the test; nothing touches mainnet.
import { Networks } from "@stellar/stellar-sdk";

/** The CTEST issuer account created on testnet in P0. */
export const CTEST_ISSUER = "GBNCHI5I3KPO2KRTO4LSN4DSZK2DZHA6L5ZCCSHOT4CBEBOWIAUZFVVF";

export interface SacFixture {
  readonly label: string;
  readonly passphrase: string;
  /** SEP-11 string. */
  readonly asset: string;
  readonly contractId: string;
  readonly source: "testnet" | "local" | "derived";
}

export const SAC_FIXTURES: readonly SacFixture[] = [
  {
    label: "testnet XLM",
    passphrase: Networks.TESTNET,
    asset: "native",
    contractId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    source: "testnet",
  },
  {
    label: "testnet CTEST",
    passphrase: Networks.TESTNET,
    asset: `CTEST:${CTEST_ISSUER}`,
    contractId: "CCWBO6JZ77QHNHYNHMP7QP5XYH6MGYXXMSEYAIR4LMGF32PVFVUDB3P2",
    source: "testnet",
  },
  {
    label: "local XLM",
    passphrase: Networks.STANDALONE,
    asset: "native",
    contractId: "CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4",
    source: "local",
  },
  {
    label: "local CTEST",
    passphrase: Networks.STANDALONE,
    asset: `CTEST:${CTEST_ISSUER}`,
    contractId: "CBT427S3MYLD3YRP7RXP6DICTKQR4C3RNXILVW7VEXV4OHJB3LA5YUET",
    source: "local",
  },
  {
    label: "testnet 12-character code",
    passphrase: Networks.TESTNET,
    asset: `LONGCODE12AB:${CTEST_ISSUER}`,
    contractId: "CDWRXHTNPBAEQLUCJG6ZXSUCLWG5NKX6N7ZLTS26QCFZJDX6FITJJ2BD",
    source: "derived",
  },
  {
    label: "mainnet XLM",
    passphrase: Networks.PUBLIC,
    asset: "native",
    contractId: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
    source: "derived",
  },
];

/** A credit asset named "XLM" by the CTEST issuer: not real XLM, and a different contract. */
export const TESTNET_XLM_LOOKALIKE_CONTRACT_ID = "CCOLY3DQNDIJRXXXWSWIXLMP7M53BGHQVLLYIP6Q7MSPYBJZDLIADMRT";
