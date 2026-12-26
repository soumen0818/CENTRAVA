// React components. Primitives are adapted from shadcn/ui (MIT) and restyled with our tokens;
// domain components follow docs/design/design-system.md §7–§9.

export { Logo, LogoMark, type LogoMarkProps, type LogoProps } from "../brand/index.js";
export { AddressDisplay, type AddressDisplayProps } from "../domain/address-display.js";
export { AmountDisplay, type AmountDisplayProps } from "../domain/amount-display.js";
export { AssetBadge, type AssetBadgeProps } from "../domain/asset-badge.js";
export { type CodeSample, CodeSnippet, type CodeSnippetProps } from "../domain/code-snippet.js";
export { ConfirmActionDialog, type ConfirmActionDialogProps } from "../domain/confirm-action-dialog.js";
export { type DataColumn, DataTable, type DataTableProps, DataTableSkeleton } from "../domain/data-table.js";
export { ENVIRONMENT_LABELS, type EnvironmentName } from "../domain/environment.js";
export { EventTimeline, type EventTimelineProps, type TimelineStep } from "../domain/event-timeline.js";
export { HashDisplay, type HashDisplayProps } from "../domain/hash-display.js";
export { PermissionGate, type PermissionGateProps } from "../domain/permission-gate.js";
export { QrCode, type QrCodeProps } from "../domain/qr-code.js";
export { SecretReveal, type SecretRevealProps } from "../domain/secret-reveal.js";
export {
  EmptyState,
  type EmptyStateProps,
  ErrorState,
  type ErrorStateProps,
  StaleDataNotice,
  type StaleDataNoticeProps,
} from "../domain/states.js";
export { StatusBadge, type StatusBadgeProps } from "../domain/status-badge.js";
export { TimeDisplay, type TimeDisplayProps } from "../domain/time-display.js";
export { cn } from "../lib/cn.js";
export { Alert, AlertDescription, type AlertProps, AlertTitle, alertVariants } from "../primitives/alert.js";
export { Badge, type BadgeProps, badgeVariants } from "../primitives/badge.js";
export { Button, type ButtonProps, buttonVariants } from "../primitives/button.js";
export { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "../primitives/card.js";
export {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../primitives/command.js";
export { CopyButton, type CopyButtonProps } from "../primitives/copy-button.js";
export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../primitives/dialog.js";
export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../primitives/dropdown-menu.js";
export { Input } from "../primitives/input.js";
export { Label } from "../primitives/label.js";
export { Select } from "../primitives/select.js";
export { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "../primitives/sheet.js";
export { Skeleton } from "../primitives/skeleton.js";
export { Tabs, TabsContent, TabsList, TabsTrigger } from "../primitives/tabs.js";
export { Textarea } from "../primitives/textarea.js";
export { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from "../primitives/tooltip.js";
export { StyleNonce } from "./style-nonce.js";
export { ThemeScript, type ThemeScriptProps } from "./theme-script.js";
export { ThemeSwitcher, type ThemeSwitcherProps } from "./theme-switcher.js";
