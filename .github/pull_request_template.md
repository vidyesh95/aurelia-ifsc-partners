## What changed

<!-- A short description of the change and why. -->

## How it was tested

<!-- Commands you ran and what you checked. -->

## Checklist

- [ ] `pnpm check`, `pnpm typecheck` and `pnpm test` pass locally
- [ ] No real business data, secrets or exports added
- [ ] No `.sqlite`, `.db`, `.env` or `.dev.vars` files added (`git ls-files | grep -E '\.(sqlite3?|db)$|\.dev\.vars|(^|/)\.env($|\.)' | grep -v -E '(^|/)\.env\.example$'` prints nothing)
- [ ] Money is handled as integer paise (no floats)
- [ ] Docs updated if behaviour, commands or KPIs changed
