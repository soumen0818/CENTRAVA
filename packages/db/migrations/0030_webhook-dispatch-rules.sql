-- Webhook dispatcher (P6-T05, webhooks.md §5): the worker leases a delivery while it sends it
-- (locked_until, 0029), and the lease is cleared when the attempt is recorded. Only the worker
-- (centrava_system) takes leases; the API's manual retry (P6-T06) changes status and schedule only.
GRANT UPDATE (locked_until) ON webhook_deliveries TO centrava_system;
