# Vendored packages

## `xlsx-0.20.3.tgz` (SheetJS Community Edition, Apache-2.0)

The sheet editor reads and writes spreadsheet files with this library. SheetJS does not publish
its current versions on npm: the newest version there is 0.18.5, which has known
vulnerabilities. The current versions are on the SheetJS download host only. This file is the
unchanged release from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`, kept here so that
a build needs no host other than the npm registry.

`package-lock.json` holds the SHA-512 hash of the file. To compare with the SheetJS copy:

```bash
curl -sL https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz | openssl dgst -sha512 -binary | base64
openssl dgst -sha512 -binary apps/web/vendor/xlsx-0.20.3.tgz | base64
```

To upgrade: download the new release file into this directory, delete the old one, change the
`xlsx` entry in `apps/web/package.json`, and run `npm install`. The source is at
`https://git.sheetjs.com/SheetJS/sheetjs`.
