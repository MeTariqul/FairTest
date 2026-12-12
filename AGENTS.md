# Project instructions

## GitHub account (always)

- Always use the **tarif account** for GitHub: the `MeTariqul` account whose
  credentials are stored in this machine's Windows Credential Manager
  (`C:\Users\tarif\...`). Never switch accounts, prompt for another
  account, or use a different token/identity.
- Commit author for this repo: `MeTariqul <metariqul@users.noreply.github.com>`
  (set locally in `.git/config`).
- Remote: `origin https://github.com/MeTariqul/FairTest.git`.
- Push via the interactive shell (`git push`), which can read the credential
  manager. The MCP git server process has no credential access and fails
  with `could not read Username for 'https://github.com'` — do not rely on
  it for pushing; verify with `git ls-remote origin main` after pushing.
- Before any push, confirm `git config user.name` / `user.email` and the
  remote URL still match the above.
