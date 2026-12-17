# ADR 004. Generate Verdant styles at build time

Status is accepted.

## Context

The ledger needs readable labels, touch controls and visible focus across
phone and desktop layouts, including dark and higher contrast settings.

## Decision

Use the [Verdant](https://verdant-design.org/) Panda CSS preset in
[panda.config.ts](../../panda.config.ts). Apply its button, card and input
recipes in React. Use semantic tokens for layout and color in the app style
sheet. Follow system theme preferences. Serve the compiled CSS locally.

## Consequences

The build needs Panda code generation before type checking and CSS extraction
before Vite builds. Generated files stay out of Git. A new component must
appear in the configured extraction paths. Verify both themes after upgrades.
