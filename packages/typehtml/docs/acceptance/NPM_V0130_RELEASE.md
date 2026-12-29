# TypeHTML v0.13.0 npm release

## Source and archive

- Source commit: `8b191c3242874b1cd9f6206bcef6a3606c285693`, verified on GitHub `main`.
- Package: `@0disoft/typehtml@0.13.0`.
- Archive: `artifacts/0disoft-typehtml-0.13.0.tgz`, 228 files.
- SHA-256: `e5f70c7dca6b6ec38ec3c232abc3ac810ee8c5467a182c2aca19bcdcad830a75`.
- SHA-512 integrity: `sha512-myOzhFpgd+jes9klLLPnowkZJADHE3mN00ICP64WdKjH7jhAkM+jvF0Rfypisrl5mn3ZtsXRwf7IHZTRMpiIbw==`.

The release archive pins the v0.13.0 installation examples. Its compiled files
matched the development archive byte for byte. The exact release archive passed
all 50 fresh npm and Bun installation checks with Node.js 22.0.0 and Bun 1.4.5.
The public `alpha` publish dry run and file allowlist check passed.
[Development verification](V0130.md)

## Registry

Published on December 7, 2026 as `@0disoft/typehtml@0.13.0`. The public registry
reported `alpha` at `0.13.0` and `latest` at `0.1.0-alpha.8`.
[npm package](https://www.npmjs.com/package/@0disoft/typehtml/v/0.13.0)

`bun scripts/registry-smoke.ts` passed with Node.js 26.13.1 and Bun 1.4.5.

- The [registry archive](https://registry.npmjs.org/@0disoft/typehtml/-/typehtml-0.13.0.tgz)
  matched the verified local archive byte for byte and had the SHA-256 and
  SHA-512 hashes listed above.
- An anonymous npm install of the exact version succeeded, and the installed
  CLI reported `0.13.0`.
- `npx` with `@alpha` initialized a fresh Node starter. Registry installation,
  generation, checking, and the ESM build passed.
- `bunx` with `@alpha` initialized a fresh Bun starter. Registry installation,
  generation, and checking passed.
