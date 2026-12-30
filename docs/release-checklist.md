# Release checklist

Nothing here is automated. Publishing (creating a public repository, pushing, tagging) is a manual decision by the maintainer.

## Before publishing

1. **Release gate.** On a machine with the recorded store (see "The full release gate needs the recorded store" in the maintainer-only `test/maintainer/README.md`): `npm ci` and `npm run release:check` must end with `RELEASE CHECK (full): PASSED`.
2. **Clean clone.** In a fresh `git clone`: `npm ci`, `npm run typecheck`, `npm run lint`, `npm run test:evidence`, `npm run build`. These need no network after `npm ci`, no credentials and no data. `git status` must stay clean.
3. **Secrets.** No `.env` value, TMB key or token appears in any commit (`git log --all -p`), in `docs/transcripts/` or in `test/fixtures/`. `.env` is never committed.
4. **Public tree.** The public repository is built from one development commit as a new commit with no parent, so no earlier commit (with maintainer-only data) is reachable from it. It leaves out `test/maintainer/` (real captures, store recordings and the fixtures whose redistribution terms are not established, see [data-licensing.md](data-licensing.md)), `docs/reviews/` and `docs/transcripts/` (recorded answers built from ATM, FGC, TMB and AMB data). Check with `git ls-tree -r` that none of these paths is present and that no blob of theirs appears under another path.
5. **Dependencies.** Run `npm audit` and compare with "Known dependency advisories" in [SECURITY.md](../SECURITY.md). Update that section, with its date, if anything changed.
6. **npm.** `package.json` has `"private": true`, so `npm publish` refuses to run. The project is not published to npm. Removing that line is a separate, deliberate decision.

## When the GitHub repository is created (manual settings)

7. **Enable private vulnerability reporting.** [SECURITY.md](../SECURITY.md) tells reporters to use it, and it is off by default. In the repository's **Settings**, open the security settings (**Advanced Security**; **Code security** on older GitHub versions) and enable **Private vulnerability reporting**. Then check that the repository's **Security** tab offers **Report a vulnerability**.
8. **First CI run.** The workflow (`.github/workflows/ci.yml`) has only been emulated locally. Watch its first run on GitHub on all four Node versions before calling CI green.
