import { encode } from "uqr";
import { cn } from "../lib/cn.js";

export interface QrCodeProps {
  /** Encoded exactly as given. */
  readonly value: string;
  /** What it contains, for screen readers: "QR code of the deposit address". */
  readonly label: string;
  readonly className?: string;
}

/** Quiet zone the QR standard asks for, in modules. */
const BORDER = 4;

/** Always dark on white, in both themes: many scanners cannot read inverted codes. */
export function QrCode({ value, label, className }: QrCodeProps) {
  const { data, size } = encode(value, { ecc: "M", border: BORDER });
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={cn("size-52 rounded-control", className)}
    >
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
