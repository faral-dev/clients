# Changelog

What changed in each release of the Faral web clients. Each release is one commit in this
repository, with a tag of the same name. A security fix is described here after it is live.

## v0.1.2 (2026-11-25)

- **Chat.** A message that reaches the app without encryption now shows the mark "Not
  encrypted". Before, it looked like any other message. The server now refuses such a
  message, and it refuses an edit of a message, because an edit could only be stored as
  readable text. System notices (for example about a call) are the only readable messages.
- **Chat.** The list of your threads and a thread that is open after a page refresh are now
  decrypted like every other message.
- **Sign-up.** When the mail service cannot prepare the mailbox of a new account, no account
  is made, and the page says so in your language.
- **Admin portal: organization recovery phrase.** The owner of an organization can make a
  phrase of 24 words, test it, and replace it. The phrase opens a key that holds a copy of
  the organization key. It is made in the browser; the server stores a wrapped key and the
  hash of a proof, never the phrase. Nothing uses the phrase yet: recovery with it comes in
  a later release. A notice advises a phrase and a second administrator while one person
  holds the organization key.
- **Admin portal: the phrase stays valid.** When an administrator replaces the organization
  key, the browser also encrypts the new key to the key of the phrase, and the server
  refuses a replacement that does not bring that copy. Before it makes the copy, the browser
  checks that the owner it knows signed for the key of the phrase. It remembers the owner
  and refuses another one.

## v0.1.1 (2026-11-25)

- **Font.** The apps use Hanken Grotesk in place of Switzer. Hanken Grotesk is under the SIL
  Open Font License, which allows the font files in a public repository; the licence of
  Switzer does not. The licence texts of Hanken Grotesk and JetBrains Mono are next to the
  font files. The font menu of the mail composer names the new font.
- **Comments.** Comments in the code no longer point to documents that are not in this
  repository.
- **README.** Chat encrypts every message. Chat has no file sharing, so the README no longer
  says "and file". The README no longer says that the assistant is off until you turn it on:
  it is available unless you or your organization switch it off, and nothing is sent until
  you use it.

## v0.1.0 (2026-11-24)

The first public release. This is what the clients do today. `README.md` says, for each
product, what is encrypted and what the server can read, and it lists the known limits.

**The apps**

- **Mail.** Reading, writing and search. Mail between Faral users is encrypted and signed in
  the browser; mail that arrives from outside is encrypted to your key when it is stored.
  Mail to a person outside Faral with a published OpenPGP key is encrypted to that key. A
  person without a key can get a link to an encrypted message with a passphrase.
- **Shared mailboxes** and extra personal mailboxes, with keys of their own. Mail sent as a
  mailbox is signed with the key of that mailbox.
- **Calendar.** Personal and shared calendars, invitations, recurring events. The
  description and the location of an event are encrypted.
- **Contacts.** Phone numbers, addresses, notes, dates and photos are encrypted.
- **Drive.** Files are encrypted in the browser before upload. Folders, sharing with other
  people, and links for people outside Faral.
- **Docs and Sheets.** Documents and spreadsheets with their earlier versions, import and
  export of Word and Excel files. The content is encrypted.
- **Chat.** Channels and direct messages. Every message and file is encrypted.
- **Search.** The index is built in the browser and stored encrypted.
- **The assistant.** Off until you turn it on. It works on readable text, which is sent to
  the Faral server and to the provider of the language model.

**Sign-in and keys**

- Sign-in with SRP: the password does not leave the browser. The keys are derived with
  Argon2id.
- Each account has a Master key, a Mail key and a Content key, made in the browser. Master
  and Content keys are OpenPGP version 6 keys with ML-DSA-65 and ML-KEM-768 next to Ed25519
  and X25519. The Mail key is a version 4 key with a classical and an ML-KEM subkey, so that
  outside senders can use it.
- Recovery of an account with a recovery phrase of 24 words.
- Key statements: a key is used only when its owner, or the organization, signed for it. A
  browser remembers the identities it saw and refuses a changed one. Two people can compare
  a safety code.
- A Mail key can be replaced. Signatures made with a replaced key can still be checked.

**The admin portal of an organization**

- Members, invitations, departments, groups and domains.
- The organization key, and its replacement when an administrator leaves.
- Shared mailboxes and calendars, with keys that the organization signs for.
- An invitation link carries the fingerprint of the organization key, so that a new member
  can tell that key from one a server made.

**Languages:** English, Dutch, German, French, Spanish and Portuguese.
