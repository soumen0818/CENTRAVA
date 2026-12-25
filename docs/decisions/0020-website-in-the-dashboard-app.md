# ADR-0020: The public website is part of the dashboard app

- **Status:** Accepted (P9-T07, 2026-12-25)
- **Date:** 2026-12-25

## Context
Centrava needs a public website: a landing page, and pages about the product, developers, security and the
project. Until now `/` sent every visitor to sign-in. The website must look like the product and must not
promise what the product cannot do.

## Decision
- The website lives in `apps/web`, in the route group `app/(site)`: `/`, `/product`, `/developers`,
  `/security` and `/about`. These names, and some kept for later, cannot be organization names.
- The dashboard's front door moves from `/` to `/dashboard`. Sign-in goes there when no other page was asked for.
- The website and the sign-in pages always follow the system's light or dark theme and offer no switcher. The
  choice made in the dashboard counts only there.
- Pictures of the product are real screens with example data, one set per theme and one for phones.
- The text says what works today. A change in the product's limits changes the website in the same commit.

## Consequences
- One design system, one build and one deployment. The website cannot drift away from the product's look.
- Anyone who runs Centrava also serves the website at `/`. If that is unwanted for them, a setting can turn `/`
  into a redirect to `/dashboard` later.
- The website is rendered on each request, because its header shows whether somebody is signed in.

## Alternatives considered
- A separate `apps/site`: a second app to build, test and deploy for five pages, with nothing gained before
  there is a hosted service.
- The website inside the documentation site: its layout is made for reading documents, and sign-in would sit on
  another address.
