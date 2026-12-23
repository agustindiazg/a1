# Security policy

## Reporting a vulnerability

Please do not report security problems in public issues, pull requests or discussions.

Report them privately through GitHub instead: open the repository's **Security** tab and choose
**Report a vulnerability**, or go straight to
[the private report form](https://github.com/agustindiazg/a1/security/advisories/new).

Include what you found, the steps to reproduce it and the impact you expect. You will get a reply
as soon as possible, and a fix will be coordinated with you before any details are made public.

## Scope

- The latest code on the `main` branch.
- The hosted app at https://a1.cientocincostudio.com and its API, OAuth and MCP endpoints.
- The A1 apps for iPhone, iPad and Mac.

Please test only against your own accounts or a local copy (`DATABASE_PATH=:memory: npm run dev`),
and do not access, change or delete other people's data.
