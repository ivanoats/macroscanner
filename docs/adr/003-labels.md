# ADR 003. Save label snapshots with explicit units

Status is accepted.

## Context

A product can change its recipe without changing its barcode. A liquid label
may specify milliliters. The catalog name alone cannot establish nutrition.

## Decision

Keep the entered label, its original measure, normalized profile, portion,
resolved nutrients and manual verification state together. Recompute on the
server. Convert ounces to grams for mass labels. Restrict volume labels to
milliliters or servings. Sum before rounding.

## Consequences

A 40 g serving with 120 kcal yields 180 kcal at 1.5 servings. Changing a
catalog record cannot revise that entry. A missing nutrient prevents saving.
An explicit zero is valid. Supporting cross-basis conversions would require
documented evidence such as density.
