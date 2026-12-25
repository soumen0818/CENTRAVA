"use client";

import { STATUS_VOCABULARY, type StatusKind, type StatusOf } from "@centrava/ui";
import {
  AddressDisplay,
  Alert,
  AlertDescription,
  AlertTitle,
  AmountDisplay,
  AssetBadge,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeSnippet,
  ConfirmActionDialog,
  DataTable,
  EmptyState,
  ErrorState,
  EventTimeline,
  HashDisplay,
  Input,
  Label,
  Logo,
  LogoMark,
  PermissionGate,
  QrCode,
  SecretReveal,
  Select,
  Skeleton,
  StaleDataNotice,
  StatusBadge,
  ThemeSwitcher,
  TimeDisplay,
} from "@centrava/ui/react";
import { Inbox, Info } from "lucide-react";
import { type ReactNode, useState } from "react";

// Sample data only (design-system §7): nothing here comes from a real organization.
const CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const W_ADDRESS = "WAQDCGGFPA4ZBV2YRWXGM7LQMZNPAVWEPTQHHDDUHSKYGBKF2LBJLDXQ";
const ACCOUNT = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const TX = "4b6f1c0e2d9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c";
const NOW = new Date("2026-12-15T10:25:05Z");
const SAMPLE_ROWS = [
  { id: "1", at: "2026-12-15T10:24:05Z", raw: "1250000000", status: "credited" },
  { id: "2", at: "2026-12-15T09:12:40Z", raw: "5", status: "unmatched" },
] as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-caption tracking-wide text-secondary uppercase">{title}</h2>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

function Statuses() {
  return (
    <>
      {(Object.keys(STATUS_VOCABULARY) as StatusKind[]).map((kind) => (
        <Row key={kind}>
          <span className="w-32 text-caption text-secondary">{kind}</span>
          {Object.keys(STATUS_VOCABULARY[kind]).map((status) => (
            <StatusBadge key={status} kind={kind} status={status as StatusOf<typeof kind>} />
          ))}
        </Row>
      ))}
    </>
  );
}

function DialogDemo() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Revoke key…
      </Button>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Revoke API key 'Backend prod' in Testnet?"
        description="Requests using this key fail immediately. This cannot be undone."
        confirmLabel="Revoke key"
        environment="testnet"
        confirmationText="Backend prod"
        onConfirm={() => new Promise((resolve) => setTimeout(resolve, 600))}
      />
    </>
  );
}

function SecretDemo() {
  const [round, setRound] = useState(0);
  return (
    <div className="flex flex-col gap-2">
      <SecretReveal
        key={round}
        name="Webhook signing secret"
        secret={`whsec_${"sampleonly".repeat(4)}`}
        onDone={() => {}}
      />
      <Button variant="link" size="sm" onClick={() => setRound((r) => r + 1)}>
        Reset demo
      </Button>
    </div>
  );
}

function Panel({ theme }: { theme: "light" | "dark" }) {
  return (
    <div data-theme={theme} className="flex min-w-0 flex-1 flex-col gap-8 bg-canvas p-6 text-primary">
      <h2 className="text-title">{theme === "light" ? "Light" : "Dark"} theme</h2>

      <Section title="Typography">
        <p className="text-display">Display 28/36</p>
        <p className="text-title">Page title 22/30</p>
        <p className="text-section">Section title 16/24</p>
        <p className="text-body">Body 14/20: deposits are credited once the ledger entry is written.</p>
        <p className="text-label text-secondary">Label 13/18 · secondary</p>
        <p className="text-caption text-secondary">Caption 12/16</p>
        <code className="text-code">dep_01jexample · {TX.slice(0, 16)}…</code>
      </Section>

      <Section title="Buttons">
        <Row>
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="success">Success</Button>
          <Button variant="danger">Danger</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="link">Link</Button>
          <Button disabled>Disabled</Button>
          <Button size="sm">Small</Button>
        </Row>
      </Section>

      <Section title="Badges and statuses">
        <Row>
          <Badge tone="success">success</Badge>
          <Badge tone="warning">warning</Badge>
          <Badge tone="danger">danger</Badge>
          <Badge tone="info">info</Badge>
          <Badge tone="neutral">neutral</Badge>
          <Badge tone="outline">outline</Badge>
        </Row>
        <Statuses />
      </Section>

      <Section title="Money and assets">
        <Row>
          <AmountDisplay raw="1250000000" decimals={7} asset="USDC" />
          <span className="text-secondary">detail</span>
        </Row>
        <Row>
          <AmountDisplay raw="1250000000" decimals={7} asset="USDC" precision="trimmed" />
          <span className="text-secondary">list (hover or focus for the exact value)</span>
        </Row>
        <Row>
          <AmountDisplay raw="-98765432101234" decimals={7} asset="XLM" precision="trimmed" />
          <span className="text-secondary">outflow</span>
        </Row>
        <Row>
          <AssetBadge code="USDC" issuerDomain="centre.io" verified />
          <AssetBadge code="USDC" verified={false} />
        </Row>
      </Section>

      <Section title="Chain identifiers">
        <AddressDisplay address={W_ADDRESS} />
        <AddressDisplay
          address={CONTRACT}
          explorerUrl={`https://stellar.expert/explorer/testnet/contract/${CONTRACT}`}
        />
        <AddressDisplay address={ACCOUNT} truncate={false} />
        <HashDisplay hash={TX} explorerUrl={`https://stellar.expert/explorer/testnet/tx/${TX}`} />
      </Section>

      <Section title="Form controls">
        <div className="flex max-w-sm flex-col gap-1.5">
          <Label htmlFor={`name-${theme}`}>Endpoint name</Label>
          <Input id={`name-${theme}`} placeholder="Backend prod" />
          <Label htmlFor={`status-${theme}`}>Status</Label>
          <Select id={`status-${theme}`} defaultValue="credited">
            <option value="credited">Credited</option>
            <option value="unmatched">Unmatched</option>
          </Select>
        </div>
      </Section>

      <Section title="Logo">
        <div className="flex flex-wrap items-center gap-6">
          <Logo className="text-[1.75rem]" />
          <Logo />
          <LogoMark className="size-10" />
          <LogoMark variant="mono" className="size-10" />
          <LogoMark className="size-4" />
        </div>
      </Section>

      <Section title="Cards and alerts">
        <Card>
          <CardHeader>
            <CardTitle>Credited volume</CardTitle>
            <CardDescription>Last 7 days · as of ledger 1,234,567 · sample data</CardDescription>
          </CardHeader>
          <CardContent>
            <AmountDisplay raw="482500000000" decimals={7} asset="USDC" precision="trimmed" className="text-title" />
          </CardContent>
        </Card>
        <Alert>
          <Info aria-hidden="true" />
          <AlertTitle>Information</AlertTitle>
          <AlertDescription>Neutral notice on a surface.</AlertDescription>
        </Alert>
      </Section>

      <Section title="Numbers, lists and history">
        <DataTable
          label={`Sample deposits, ${theme}`}
          rowKey={(row) => row.id}
          rows={SAMPLE_ROWS}
          columns={[
            { id: "recorded", header: "Recorded", cell: (row) => <TimeDisplay at={row.at} now={NOW} /> },
            {
              id: "amount",
              header: "Amount",
              align: "end",
              cell: (row) => <AmountDisplay raw={row.raw} decimals={7} asset="USDC" precision="trimmed" />,
            },
            { id: "status", header: "Status", cell: (row) => <StatusBadge kind="deposit" status={row.status} /> },
          ]}
        />
        <EventTimeline
          label={`Sample history, ${theme}`}
          steps={[
            { id: "chain", title: "Confirmed in ledger 1,234,567", state: "done", at: "2026-12-15T10:21:05Z" },
            { id: "match", title: "Not matched to a customer", state: "problem", detail: "It named no customer." },
            { id: "reconciled", title: "Not yet reconciled", state: "pending" },
          ]}
        />
        <QrCode value={W_ADDRESS} label="QR code of a sample deposit address" className="size-32" />
      </Section>

      <Section title="States">
        <Card className="p-0">
          <EmptyState
            icon={<Inbox aria-hidden="true" />}
            title="No deposits yet"
            description="Deposits appear here when a customer sends funds to one of their deposit addresses."
            action={<Button variant="secondary">Create deposit address</Button>}
          />
        </Card>
        <ErrorState
          message="The API did not answer in time. Check your connection and try again."
          requestId="req_01jsample"
          onRetry={() => {}}
        />
        <StaleDataNotice status="behind" ledger={1234567} asOf={new Date("2026-12-15T10:21:05Z")} now={NOW} />
        <StaleDataNotice status="halted" ledger={1234500} asOf={new Date("2026-12-15T09:58:00Z")} now={NOW} />
        <div className="flex flex-col gap-2" role="status">
          <span className="sr-only">Loading example</span>
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </Section>

      <Section title="Permissions">
        <Row>
          <PermissionGate allowed reason="">
            <Button variant="secondary">Allowed action</Button>
          </PermissionGate>
          <PermissionGate allowed={false} reason="Only admins and owners can revoke API keys.">
            <Button variant="danger">Revoke key</Button>
          </PermissionGate>
        </Row>
      </Section>

      <Section title="Code">
        <CodeSnippet
          title="Create a customer"
          samples={[
            {
              id: "curl",
              label: "cURL",
              code: 'curl https://api.centrava.example/v1/customers \\\n  -H "Authorization: Bearer $CENTRAVA_API_KEY" \\\n  -d \'{"external_ref":"user_42"}\'',
            },
            {
              id: "sdk",
              label: "SDK",
              code: 'const customer = await centrava.customers.create({ external_ref: "user_42" });',
            },
          ]}
        />
      </Section>

      <Section title="Sensitive actions">
        <Row>
          <DialogDemo />
        </Row>
        <SecretDemo />
      </Section>
    </div>
  );
}

export function Gallery() {
  return (
    <main className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-subtle bg-surface px-6 py-3">
        <div>
          <h1 className="text-section">UI gallery</h1>
          <p className="text-caption text-secondary">
            Development only · sample data · dialogs and tooltips follow the page theme
          </p>
        </div>
        <ThemeSwitcher />
      </header>
      <div className="flex flex-col xl:flex-row">
        <Panel theme="light" />
        <Panel theme="dark" />
      </div>
    </main>
  );
}
