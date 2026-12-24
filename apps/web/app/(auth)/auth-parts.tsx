import { Alert, AlertDescription } from "@centrava/ui/react";
import Link from "next/link";
import type { ReactNode } from "react";

export function AuthHeading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h1 className="text-title">{title}</h1>
      <p className="text-secondary">{children}</p>
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <Alert tone="danger" role="alert">
      <AlertDescription className="text-primary">{message}</AlertDescription>
    </Alert>
  );
}

export function AuthLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="text-info underline underline-offset-4 hover:no-underline">
      {children}
    </Link>
  );
}
