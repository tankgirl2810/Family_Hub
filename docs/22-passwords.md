# 22. Passwords: the household's vault

One place for the household's logins, bank cards, addresses and secure notes, kept on the home server
instead of with a company. It is **Vaultwarden**, a small server that the free **Bitwarden** apps and
browser add-ons sign in to. Those apps fill passwords in for you, the way LastPass does.

What you end up with:

| | What it is | Who sees it |
|---|---|---|
| **Your vault** | Your own account, with your own master password | Only you |
| **Your partner's vault** | Their own account, with their own master password | Only them |
| **Household** | A shared space (Bitwarden calls it an *organisation*) with collections such as **Shared** and **Cards and banking** | Both of you |

Family Hub's **Passwords** page has the vault's address and an **Open the vault** button. Family Hub
only points the way: it never sees inside the vault, and the vault's sign-in is separate from your
Family Hub passcode.

Who does what:

| Part | Who |
|---|---|
| 1. Start the vault and give it an https address | The admin: whoever looks after the server |
| 2. Make your account | Each of you |
| 3. Close sign-ups | The admin |
| 4. Make the shared Household space | One of you makes it, the other is added |
| 5. Put it on your devices | Each of you |
| 6. Move over from LastPass | Each of you |
| 7. Backups | The admin |

Button names in Bitwarden and Tailscale change a little between versions. If one is not where this
guide says, look for the nearest name.

## Why Tailscale is part of it

The Bitwarden apps refuse to talk to a vault over plain `http`. They want `https`, with a real
certificate. Tailscale ([guide 4](04-syncing.md), "Syncing away from home") gives the server both, for
free, on an address like

```
https://server-name.your-tailnet.ts.net
```

That address only works on devices with Tailscale switched on and signed in to your household's
Tailscale network. Nothing is opened to the internet, so the same address works at home and away, and
nowhere else.

Two things follow from that:

- **Every device that uses the vault needs Tailscale**, at home as well as away.
- **With Tailscale off you still have your passwords.** Each app keeps its own locked copy on the
  device. Tailscale is only needed to fetch changes and to save new ones.

## Part 1. The admin: start the vault

All of this is done once, on the server.

### 1. Switch on https in Tailscale

Sign in at [login.tailscale.com/admin/dns](https://login.tailscale.com/admin/dns) as the person who
owns the Tailscale network.

1. Check **MagicDNS** is on.
2. Under **HTTPS Certificates**, press **Enable HTTPS**.

Tailscale warns that the server's name and your network's name go into a public list of certificates.
That is only the name; the vault itself stays private. If the server's name says more than you would
like, rename it on the **Machines** page first.

### 2. Give the vault its address

On the server:

```bash
sudo tailscale serve --bg http://127.0.0.1:8222
```

Tailscale answers with the address, something like:

```
Available within your tailnet:
https://server-name.your-tailnet.ts.net/
```

Copy it, without the last `/`. This is the address everyone will use. The command is remembered, so
it survives a restart of the server.

- If Tailscale says port 443 is taken, use another one:
  `sudo tailscale serve --bg --https=8443 http://127.0.0.1:8222`. The address then ends in `:8443`.
- `tailscale serve status` shows what is being served. `sudo tailscale serve --https=443 off` stops it.
- Never use `tailscale funnel` for the vault. Funnel puts a page on the public internet.

### 3. Fill in `.env`

In the project folder, in `.env`:

```
VAULT_LINK=https://server-name.your-tailnet.ts.net
VAULT_SIGNUPS=true
```

Set `VAULT_LINK` before anyone makes an account: sign-in keys are tied to it.
`VAULT_SIGNUPS=true` lets the two of you create your accounts. You switch it off in part 3.

### 4. Make its folder and start it

The vault's files live in `vaultwarden` inside the stack folder (`STACK_DIR` in `.env`). Make the
folder yourself, so it belongs to you and not to root:

```bash
mkdir -p stack/vaultwarden
```

(If `STACK_DIR` points somewhere else, make it there: `mkdir -p /path/to/stack/vaultwarden`.)

Then add `--profile passwords` to the start command you already use, for example:

```bash
docker compose --profile search --profile torrent --profile media --profile series --profile passwords up -d
```

### 5. Check it

On a computer with Tailscale on, open the address. You should see Bitwarden's sign-in page. The very
first visit can take a minute while Tailscale fetches the certificate.

In Family Hub, **Admin → Hub → Manage the programs** now lists **Vaultwarden** as running, and the
**Passwords** page appears in the menu for admins and full members (not guests or restricted
profiles).

## Part 2. Each of you: make your account

Do this on a computer, with Tailscale on.

1. Open the vault's address (or **Passwords → Open the vault** in Family Hub) and press
   **Create account**.
2. **Email**: your real one. It is only used as your sign-in name; the vault sends no mail.
3. **Master password**: make it long, four or five unrelated words is good, and unlike any password
   you use anywhere else.

   **There is no reset.** Nobody, the admin included, can get into a vault whose master password is
   lost. Write it on paper and keep the paper somewhere safe at home. A sealed envelope each, that
   the other knows the place of, also covers the day one of you cannot get to your own.
4. Leave the hint empty.
5. Sign in, then switch on two-step login: **Settings → Security → Two-step login → Authenticator
   app**. Scan the code with an authenticator app on your phone, then press **View recovery code**
   and write that on the same piece of paper.

## Part 3. The admin: close sign-ups

Once both accounts exist, in `.env`:

```
VAULT_SIGNUPS=false
```

and run the start command from part 1 again. From now on nobody can make an account, even someone
who gets on to your Tailscale network.

## Part 4. The shared Household space

One of you does steps 1 to 3. It does not matter who; both of you end up able to manage it.

1. In the web vault, press **New organisation** (in the left-hand menu). Name it **Household**. The
   email can be your own.
2. Open **Household → Collections**. Rename **Default collection** to **Shared**, and add any others
   you want, for example **Cards and banking**. Two or three is plenty.
3. Open **Household → Members → Invite member**. Enter the other person's vault email, set the role
   to **Owner**, and tick every collection. No invitation mail is sent; they are added straight away
   and show as waiting to be confirmed.
4. Still under **Members**, open the **⋮** menu beside their name and press **Confirm**. It shows a
   short phrase of five words. The other person finds theirs under **Settings → My account →
   Fingerprint phrase**. If the two match, confirm.

Making you both **Owner** means either of you can add collections, and the Household space is not
lost if one account is.

### What goes where

| Put it in | Examples |
|---|---|
| **Your own vault** | Your email, your work logins, your own social accounts |
| **Household → Shared** | Streaming, utilities, the router, supermarket, shared email |
| **Household → Cards and banking** | Joint bank logins, shared credit and debit cards |

- **A new shared item**: press **New**, pick the type (**Login**, **Card**, **Identity** or
  **Note**), and set **Owner** to **Household** and the collection before saving.
- **An item already in your own vault**: open its **⋮** menu and press **Assign to collections**.
  It then belongs to Household, not to you.
- **A card**: **New → Card**, with the number, expiry and security code. The apps offer it on
  payment pages.

## Part 5. On your devices

For every device: **Tailscale first, then Bitwarden.** In each Bitwarden app the one unusual step is
telling it to use your own vault instead of bitwarden.com, before you sign in.

### Tailscale, on each device

1. Install **Tailscale**: from [tailscale.com/download](https://tailscale.com/download) on a
   computer, the App Store on an iPad or iPhone, the Play Store on Android.
2. Sign in to the household's Tailscale network. If it belongs to the other person, they invite you
   first: **Users → Invite users** in the Tailscale admin pages.
3. Leave it switched on. On Android you can make that stick: **Settings → Network and internet →
   VPN → Tailscale → Always-on VPN**.

### Firefox

1. Open [addons.mozilla.org](https://addons.mozilla.org), search for **Bitwarden Password
   Manager**, and press **Add to Firefox**.
2. Pin it: press the puzzle-piece button in the toolbar, then the cog beside Bitwarden, then **Pin
   to Toolbar**.
3. Press the Bitwarden shield. On the sign-in screen, find **Logging in on: bitwarden.com** (on
   some versions **Accessing**), open it and choose **Self-hosted**.
4. In **Server URL** paste the vault's address and press **Save**.
5. Enter your vault email, press **Continue**, then your master password and your two-step code.
6. Stop Firefox saving passwords itself, so the two do not fight: **Settings → Privacy & Security
   → Passwords**, and untick **Ask to save passwords**.

### Chrome

1. Open the [Chrome Web Store](https://chromewebstore.google.com), search for **Bitwarden
   Password Manager**, and press **Add to Chrome**.
2. Pin it: press the puzzle-piece button in the toolbar, then the pin beside Bitwarden.
3. to 5. The same as Firefox: choose **Self-hosted**, paste the address, sign in.
6. Stop Chrome saving passwords itself: **Settings → Autofill and passwords → Google Password
   Manager → Settings**, and switch off **Offer to save passwords and passkeys** and **Sign in
   automatically**.

Edge, Brave and other Chrome-based browsers take the same add-on from the same store.

### iPad or iPhone

1. Install **Bitwarden Password Manager** from the App Store.
2. Open it. On the first screen, tap **Logging in on: bitwarden.com** and choose **Self-hosted**.
   Paste the vault's address into **Server URL** and tap **Save**.
3. Enter your vault email, tap **Continue**, then your master password and two-step code.
4. In Bitwarden, open **Settings → Account security** and switch on **Unlock with Face ID** (or
   Touch ID), so you are not typing the master password each time.
5. Let it fill passwords in: open the iPad's own **Settings → General → AutoFill & Passwords**,
   switch on **AutoFill Passwords and Passkeys**, and tick **Bitwarden**. Untick **Passwords** (or
   **iCloud Keychain**) if you want Bitwarden to be the only one. On older iPads this is under
   **Settings → Passwords → Password Options**.

After that, tapping a sign-in box in Safari or an app offers the matching login above the keyboard.

### Android

1. Install **Bitwarden Password Manager** from the Play Store.
2. Open it. Tap **Logging in on: bitwarden.com** and choose **Self-hosted**. Paste the vault's
   address into **Server URL** and tap **Save**.
3. Enter your vault email, tap **Continue**, then your master password and two-step code.
4. In Bitwarden, open **Settings → Account security** and switch on **Unlock with biometrics**.
5. Let it fill passwords in: **Settings → Autofill → Autofill services**, switch it on, and choose
   **Bitwarden** when Android asks which service to use.
6. Stop Chrome on the phone saving passwords itself: in Chrome, **Settings → Google Password
   Manager → Settings**, switch off **Offer to save passwords**.

### Good to know

- **Changes made elsewhere** reach a browser within a moment. A phone or tablet fetches them when
  you open Bitwarden; pull the list down to fetch now, or use **Settings → Vault → Sync now**.
- **Windows and Mac** also have a Bitwarden desktop app, set up the same way. The browser add-on is
  enough for most people.
- **A lost or sold device**: in the web vault, **Settings → Security → Deauthorize sessions**
  signs your account out everywhere.

## Part 6. Moving over from LastPass

Each of you moves your own vault. Do it on a computer. It takes about ten minutes.

1. **Export from LastPass.** Press the LastPass add-on, then **Account → Fix a problem yourself →
   Export vault items → Export data for use anywhere**. (On older versions: **Account Options →
   Advanced → Export → LastPass CSV File**.) Give your LastPass master password. It saves a file
   called `lastpass_vault_export.csv`.

   That file is every password you have, in plain text. Do not email it or leave it in a synced
   folder.
2. **Import into your vault.** In the web vault: **Tools → Import data**. Leave **Vault** on **My
   vault**, set **File format** to **LastPass (csv)**, choose the file, and press **Import data**.
   LastPass folders come across as folders.
3. **Check it.** Open a handful of items of each kind, cards and secure notes especially. Things
   that do not travel in the file and need adding by hand:
   - files attached to LastPass items;
   - codes held in the LastPass Authenticator app (move those to another authenticator, or into
     each login's **Authenticator key** box);
   - items someone else shared with you in LastPass, if they were not in your export.
4. **Move the shared ones.** Tick the items you both need, press the **⋮** menu at the top of the
   list, then **Assign to collections**, and pick **Household** and a collection. If you both had
   the same login in LastPass, only one of you needs to move it; the other deletes theirs.
5. **Delete the export.** Delete `lastpass_vault_export.csv` and empty the Recycle Bin.
6. **Run both for a fortnight.** Leave LastPass installed but stop adding to it. When nothing has
   been missing, remove the LastPass add-on and apps, then delete the LastPass account from its
   account settings.

The Bitwarden add-on can also import straight from a LastPass account with no file (**Settings →
Vault options → Import items**, format **LastPass**). That route has not been tried with a vault on
your own server; the file route above has no moving parts.

## Part 7. Backups

You are the backup now. If the server's disk fails and there is no copy, every device still has its
own locked copy for a while, but the vault is gone. Three layers, the first two automatic:

**1. The nightly copy to a second disk** ([guide 6](06-your-data-and-backups.md)) takes the vault's
folder along with everything else, as `settings/<date>/vaultwarden`. Check it is on: **Admin → Hub →
Copies to a second disk**.

**2. A dated copy by script**, for a disk or machine the nightly copy does not reach:

```bash
bash scripts/backup-vault.sh /path/to/another/disk/vault-backups
```

It asks the vault for a consistent copy of its database, packs it with the attached files and
sign-in keys into `vault-<date>.tar.gz`, and keeps the newest 30. To run it every night at three,
add a line with `crontab -e` (use the project folder's real path):

```
0 3 * * * bash /path/to/Family_Hub/scripts/backup-vault.sh /path/to/another/disk/vault-backups
```

**3. Your own export, now and then.** In the web vault: **Tools → Export vault**, format **.json
(Encrypted)**, **Password protected**, with a password you will remember. Keep the file on a USB
stick. It can be imported into any Bitwarden, the company's included, if the server is ever gone
for good. Export **Household** separately from its own **Export** page.

Every one of these copies is as locked as the vault: useless without a master password.

The vault is **not** in the setup file ([guide 7](07-sharing-on-github.md)), because that file is
made to be handed to other people.

### Putting a copy back

1. Stop the vault: `docker compose --profile passwords stop vaultwarden`.
2. Empty `stack/vaultwarden` (move what is there aside, do not delete it yet).
3. From a script copy: unpack it into the folder, `tar -xzf vault-<date>.tar.gz -C stack/vaultwarden`,
   and rename the `db_<date>_<time>.sqlite3` file inside to `db.sqlite3`.
   From the nightly copy: copy the contents of `settings/<date>/vaultwarden` into the folder.
4. Start it again with the start command from part 1.

Try this once on a spare folder before you need it.

## Updating it

The version is the number after `vaultwarden/server:` in `docker-compose.yml`. To move to a newer
one, change the number, then:

```bash
docker compose --profile passwords pull vaultwarden
```

and run the start command from part 1. Run a backup first.

## If something is not working

| What you see | What to do |
|---|---|
| The address does not open at all | Tailscale is off on this device, or signed in to a different network. On the server, `tailscale serve status` should list the address |
| "This browser requires HTTPS to use the web vault" | You opened it by the server's number or with `http://`. Use the `https://…ts.net` address |
| A certificate warning on the first visit | Wait a minute and reload; Tailscale is still fetching the certificate |
| "502 Bad Gateway" | The vault is not running. `docker logs vaultwarden` says why |
| The log says "Permission denied" | Docker made the folder as root. `sudo chown -R $(id -u):$(id -g) stack/vaultwarden`, then start it again |
| **Create account** is refused | `VAULT_SIGNUPS` is `false`. Set it to `true`, run the start command, make the account, then set it back |
| The app says it cannot reach the server | Check the server address in the app has no space or `/` at the end, and that Tailscale is on |
| A phone does not show a new password | Open Bitwarden and pull the list down to sync |
| Family Hub's Passwords page says "Not set up yet" | Save the address under **Admin → Hub → Connections → Passwords** (or `VAULT_LINK` in `.env`) |
| A master password is forgotten | It cannot be reset. Use the paper copy. Without it that account's own items are lost; Household items are still there for the other person |
