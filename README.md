# Faral clients

This repository holds the source of the Faral web clients. Faral is a workspace with mail,
calendar, contacts, Drive, Docs and chat. The clients encrypt and decrypt in the browser:
they make the keys, wrap them, and sign. This code is public so that anyone can check how
that is done, and where it stops.

The Faral servers are not in this repository.

## What is encrypted, and what the server can read

The encryption protects what is stored on the Faral servers and what passes through them.
It does not hide everything, and this section says exactly what.

| | Encrypted in the browser | The server can read |
|---|---|---|
| Mail | The body and the attachments of mail between Faral users, drafts, and your copy of what you send. Mail that arrives from outside is encrypted to your key when it is stored | Who mails whom, the subject, the dates, the sizes, the folder names. Mail to or from a person with no key passes the server as ordinary mail |
| Calendar | The description and the location of an event | The title, the times, the recurrence, the attendees, free and busy |
| Contacts | Phone numbers, addresses, notes, dates, photos | The name, the mail addresses, the group names |
| Drive | The content of a file | The names of files and folders, the type, the size, the labels, who a file is shared with |
| Docs and Sheets | The content, the earlier versions, the images | The title and the names of versions |
| Chat | Every message | The names of channels, the topic, who is a member, the reactions |
| Search | The index, which is built in the browser and stored encrypted | The text you type in a recipient field, to find a contact |
| Mail filters | | The rules and the blocked senders: the server runs them when mail arrives |

Why some of this is readable: a server that delivers mail must know the recipient, mail to
an outside address needs a readable subject, and an invitation needs its time and its
attendees. Titles and names of events, files, documents and channels are readable today for
a simpler reason: encrypting them is not built yet.

### The assistant

The assistant is the one feature that works on readable text. What you ask it, the draft
that is open, and the mail and events it reads to answer you are sent to the Faral server
and to the provider of the language model (Mistral). Nothing is sent until you use it. You
can switch it off for yourself, and an organization can switch it off for everyone. The
conversations that are stored afterwards are encrypted.

### Known limits

The clients check the keys they use: a key is accepted when its owner, or the organization,
signed for it, and a browser remembers the keys it saw. This stops a server that reads, and
a server that changes a key you already know. It does not yet stop everything a server
could do if it actively lied:

- **First contact.** The first time your browser sees a person or an organization, it has
  nothing to compare with. There is no public log of keys yet. Compare the safety code with
  the other person when it matters.
- **Who is a member.** The server says who is a member of a channel, a shared mailbox, a
  shared calendar or the group of administrators, and the clients give the keys to those
  members. A server with an account of its own could add that account.
- **A new member of an organization** checks the organization key against a fingerprint
  in the invitation link, which the administrator's browser puts there and no server
  receives. This holds when the link reaches the person through a channel that the Faral
  server does not control.
- **Order and binding.** For some kinds of data the server can serve an older version, or
  swap one encrypted item for another of the same kind.
- **Escrow in an organization.** The Master key of a member of an organization is escrowed
  to the organization key, and each administrator holds that key. So an administrator can
  open a member's account. A personal account has no such way in.
- **The browser.** Web clients are loaded from the server each time. A server that sends
  changed code gets what the code can reach. Proof that the live clients are this code is
  planned and not built.

Signatures on mail are classical (Ed25519). Keys and their statements are post-quantum
(ML-DSA-65 with Ed25519, ML-KEM-768 with X25519); the published Mail key is an OpenPGP
version 4 key with a classical and a post-quantum subkey, so that outside senders can use
it.

## What is here

| Path | What it is |
|------|------------|
| `apps/web` | The mail, calendar, contacts, Drive, Docs and chat client. It holds the key vault and the encryption of content |
| `apps/login` | Sign-in: SRP, Argon2id, the unlock of the Master key, and account recovery |
| `apps/admin` | The admin portal of an organization: the organization key and the keys of shared mailboxes and calendars |
| `packages/keys` | Key creation, key statements, wrapping and recovery, shared by the apps |
| `packages/core`, `packages/ui`, `packages/i18n` | Shared logic, components and translations |

## Build and test

Use the Node.js version in `.nvmrc`.

```bash
npm ci
npm run build:web      # also build:login, build:admin
npm run test:frontend  # the unit and component tests of every app and package
npm run lint
```

The apps call the Faral API. A build runs its tests without a server; a running app needs
one.

## How this repository is updated

Development happens in a private repository. After a release is deployed, a job copies the
client code here as one commit. The history here is one commit for each release, and
`CHANGELOG.md` says what changed in each.

## Licence

Faral's own code in this repository is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later version.

The sheet editor uses HyperFormula, which is licensed under GPL-3.0-only. The web client as
a whole is therefore distributed under version 3 of the License. The full text is in
`LICENSE`.

The fonts in `apps/*/static/fonts` are not Faral's own work. Hanken Grotesk and JetBrains Mono
are under the SIL Open Font License, version 1.1. The licence text of each is in that folder.
