-- Expired sign-ins are deleted every day. A session row holds an IP address and the name of a browser,
-- and Better Auth deletes one only when its cookie is used again after the end, which often never happens.
-- The worker may see which rows have expired and delete them; tokens, addresses and users stay out of
-- its reach.
GRANT SELECT (id, expires_at), DELETE ON sessions TO centrava_system;--> statement-breakpoint
GRANT SELECT (id, expires_at), DELETE ON verifications TO centrava_system;
