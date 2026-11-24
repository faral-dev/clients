# Security

## Report a problem

Send a report of a security problem to **security@faral.io**. Do not open a public issue.

You can encrypt the report. The OpenPGP key of the address is published with Web Key
Directory, so a mail program with OpenPGP support finds it by the address:

```bash
gpg --locate-keys --auto-key-locate clear,wkd security@faral.io
```

Please include:

- what you found, and in which part (the web client, sign-in, the admin portal, a server);
- the steps to see it, or a proof of concept;
- what an attacker can do with it.

## What to expect

- We confirm that we received your report.
- We tell you what we found and what we will do.
- We fix a confirmed problem and deploy the fix before we publish the code of the fix here.
  The code in this repository is published after it is deployed.
- We name you in the release notes if you want that.

Please give us time to deploy a fix before you publish. Do not read, change or delete data
of other people, and do not disturb the service for others, while you test.

## Scope

In scope: the code in this repository, and the Faral service at `faral.io` and its
subdomains.

Not in scope: denial of service by volume, social engineering of Faral staff or users, and
problems that need a device that is already under the attacker's control.
