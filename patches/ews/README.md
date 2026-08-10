# EWS-runtime upstream Codex patches

This directory is intentionally empty at the Gate 0 baseline. Product code
must be added under `product/` and must not require a private Codex core fork.

If an upstream Codex defect demonstrably blocks the product, add one directory
or Markdown record per independent patch. Each record must include:

- a concise problem statement and motivation;
- the affected pinned upstream SHA;
- the exact source files and commit that implement the patch;
- the regression test command and observed result;
- an upstream issue or contribution reference, or a documented reason one is
  not yet possible; and
- a removal plan tied to an upstream upgrade.

Do not place product features, unrelated fork customizations, or untested
patches here. See [ADR-001](../../docs/adr/ADR-001-codex-native-kernel.md) for
the governing policy.
