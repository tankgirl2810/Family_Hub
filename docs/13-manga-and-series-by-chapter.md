# 13. Graphic novels, manga and series by chapter

The Library has two halves:

| Half | What is in it |
|---|---|
| **Books** | Fiction, non-fiction, tabletop and unsorted books |
| **Graphic novels** | Comics, graphic novels and whole manga volumes from the library, plus manga and manhwa followed **chapter by chapter** |

Family Hub remembers which half you had open, per profile and per device.

## Two ways a manga gets here

| | Whole volumes | Chapter by chapter |
|---|---|---|
| Good for | Finished series, collected editions | Series still coming out |
| Found with | **Discover** (the book search) | **Library → Graphic novels → Follow a new series** |
| Kept in | The book library, like any comic | The series folder, as one CBZ file per chapter |
| Read on | Any device, like a book | Tachimanga on an iPad, or any browser |

The book search cannot find single chapters. It looks through indexers,
which carry whole volumes and packs. Chapters come from reading sites.

## The two programs behind it

| Program | Its job | Its own page |
|---|---|---|
| **Suwayomi** (the series server) | Follows series on reading sites and downloads every chapter. It uses the same kind of sources as Tachimanga | Port 4567 |
| **Komga** | Hands the downloaded chapters to reading apps such as Tachimanga, with an account for each reader | Port 25600 |

A long series would be hundreds of "books" in the book library, so chapters
are kept apart from it. Family Hub does not touch the book library for any of
this. Komga only reads the chapters; it cannot change them.

### Switching it on

1. In the `.env` file, give both programs a password of your choosing:

   ```
   SUWAYOMI_AUTH_MODE=basic_auth
   SUWAYOMI_USER=bookhub
   SUWAYOMI_PASS=something-long
   KOMGA_USER=bookhub@bookhub.local
   KOMGA_PASS=something-else-long
   ```

2. In the project folder run:

   ```
   docker compose --profile series up -d
   ```

3. Open the series server's own page, `http://<the computer's address>:4567`,
   and sign in with the name and password from step 1.
4. Go to **Settings → Browse → Extension stores** and press **Add extension
   store**. Paste the address of a source list. This is the same address you
   added to Tachimanga as a repository.
5. Go to **Browse → Extensions** and install the sites you read on.
6. In Family Hub open **Admin → Hub → Connections → Series by chapter**
   and press **Test connection**.

The test says how many sources it found. It also sets the series server to
download every new chapter of every followed series as a CBZ file. Its own
defaults would skip a series while you still have unread chapters.

Family Hub never adds a source list or a source itself. Which sites you use is
your choice, and is made in the series server. If you read in Tachimanga, its
extension repository address (Tachimanga: **More → Settings → Browse →
Extension repos**) is the one to paste here; the same sites then work in
Family Hub without Tachimanga.

Without step 1 the series server's page is open to anyone on your home
network, and it shows everything that is followed.

### Languages

Many sources come in dozens of languages. Family Hub searches the ones listed
under **Languages to search** (short codes, separated by commas). It starts
as `en`. Add `ko` or `ja` to search Korean or Japanese sources too.

## Who can do what

| | Admins | Members who can find new books | Other members | Guests |
|---|---|---|---|---|
| See the series shelf and read | Yes | Yes | Yes | Never |
| Follow a new series, stop following, download more | Yes | Yes | No | Never |

An admin can switch the shelf off for one profile: **Admin → Hub → Profiles → Can see series by chapter**. That covers the
covers, pages and chapter files as well as the shelf.

Following is tied to **Can find new books** because following downloads a
whole series, which can be several GB.

## Following a series

1. Open **Library → Graphic novels**.
2. Press **Follow a new series** (once something is followed it is folded
   into one line), type a title and press **Search**. Results
   are grouped by site.
3. Press **Follow**.

Every chapter is queued to download straight away. New chapters are looked
for twice a day and downloaded as they appear. **Look for new chapters**
does it on demand.

A series whose publication is **Finished** or **Cancelled** is not looked at for new chapters: every
chapter already found is downloaded, and it is put in the series server's category "Finished or
cancelled (not checked for new chapters)", which its updates leave out. If the site later says it is
ongoing again, it comes back out. **Look for new chapters** on its page still checks once.

### Watching chapters download

**Downloads** lists the chapters the series server is fetching, under the
films, TV and books (press **Manga and manhwa** to see them alone). Each row
names the series and the chapter, and its name opens the series.

- **Downloading**: a bar shows how far along it is.
- **Failed**: the series server tried the chapter a few times and gave up,
  usually because the reading site was away or no longer has it. Failed
  chapters are folded under **Failed**, with how far each one got. They are
  no longer in line, so they do not hold the others up. Family Hub puts
  them back in line by itself: see "Failed chapters are tried again" below.
- **Waiting their turn**: folded under that name, in the order they will be
  fetched. A long queue lists the next hundred and counts the rest.

The list refreshes every few seconds. Everyone who can read series sees it;
it shows even while qBittorrent is away.

### Failed chapters are tried again

Chapters usually fail because the reading site changed something, and the
cure is a newer add-on for that site. Family Hub looks after both, with
nothing for you to press:

- Every six hours it asks the series server's add-on store for newer
  versions of the add-ons already installed, and installs them.
- Straight after an add-on is updated, every failed chapter goes back in the
  download queue.
- Otherwise failed chapters go back in the queue about once a day, in case
  the site was only away for a while.

A chapter the site no longer has will fail again each time; it stays under
**Failed** and does no harm there. If a whole site keeps failing for days
and its add-on has no newer version, the site itself has changed or gone:
follow the series from another site (see "The same series followed twice"
below).

### Chapters the site lists twice

Some sites list a chapter twice: two translations, or "Ch. 21" and "Ch. 21 (18+)". Family Hub keeps
one copy of each chapter number. It prefers the copy marked 18+, uncensored, uncut or similar, then the
one whose name says more than the number, then the newest. Only that copy is downloaded, counted,
shown and put in the comic file and the reading-app book. The series' page says how many chapters the
site lists twice. If the other copy was already downloaded, it is deleted from the series server once
the kept copy has arrived (checked every ten minutes, with the comic files).

Chapters are fetched through the VPN (guide 14), like torrents: the series server shares the VPN
container's connection. Starting the `series` profile starts the VPN container too, so the VPN settings
in `.env` are needed. If the VPN drops, no chapters are fetched until it is back. Some reading sites are
stricter with VPN addresses; if one stops answering, try another VPN country (`VPN_COUNTRIES`).

Followed series sit in the Library with the other graphic novels (the **Series** tab
too), tagged **Chapter by chapter** and with how far publication has got: **Ongoing**,
**Hiatus**, **Finished** (or Cancelled, Licensed). The reading site's own genres become
community tags. All of these can be searched and picked like any tag, and the series can
be sorted with the rest. Each card shows how many chapters have been read and how many
are new, and has **Add to my books** and, once the comic file is made, **Download CBZ**; the title opens the series, where chapters can be
read in the browser.

### The same series followed twice, and deleting one

It is easy to follow one series from two sites: the same title turns up on
each. Family Hub leaves both alone, because which copy to keep is your call,
but it points them out:

- each copy's card says **Followed twice**;
- the series panel at the top of Graphic novels names them, each a link;
- each copy's page says where the other is from, with its chapters, how many
  are kept and how many are read, so you can tell the better copy.

To remove the spare, an admin opens it and presses **Delete series**. Family
Hub asks first, naming the series and its site and saying what will go:

- it is no longer followed, and any of its chapters still waiting come off
  the download queue;
- the chapters kept on the server are deleted, with the comic file made from
  them, and it comes out of everyone's My books;
- any of its chapters set aside in needs-attention go too.

Chapters read in the copy you delete are marked read in the copy you keep,
so nobody loses their place. Tags and ratings belong to the title, so the
copy you keep still has them. A deleted series stays gone: nothing looks for
its chapters again. If you change your mind, search for it and follow it
afresh.

**Delete series** is for admins only, like deleting a book or a film. It
works on any series from a reading site, followed twice or not. A series made
of files you put in the series server's own folder is not deleted this way:
take the files out of that folder.

### Moving a series to another site

When a site stops working for a series, search for the title, follow it at
another site, and press **Stop following** on the old copy. Family Hub then
tidies up by itself:

- the new copy downloads every chapter that site has;
- once the new copy has nothing left waiting in the download queue, the old
  copy's chapters are moved to `needs-attention/_old-sources`, in a folder
  named after the series and its old site, and chapters read in the old copy
  are marked read in the new one;
- Komga is told to look again and to empty its bin, so the old copy leaves
  the reading apps too. This takes up to twenty minutes.

Only the title's own chapters are waited for. Other series still downloading,
and chapters the series server gave up on, do not hold it up. The same tidy-up
in Komga follows **Delete series**.

Nothing is thrown away in a move: the old chapters sit in needs-attention
until you delete that folder yourself. Chapters only the old site had are
there too; they are not joined into the new copy.

## One comic file for the whole series

As soon as chapters are kept, Family Hub joins them into **one comic file (CBZ)** for the series, by
itself, checking every ten minutes. Inside, each chapter is a folder of its own ("0003 Chapter 3"), and
the file's ComicInfo.xml names the page each chapter starts on, so comic readers that read it show a
chapter list. A long series comes in parts of 50 chapters ("Part 2 (Chapter 51 – Chapter 100)").

- The series' page shows each part under **As comic files**: **Download CBZ** when it is ready, or
  that it is waiting or being put together.
- When new chapters arrive, only the last part is made again. While chapters are still downloading,
  only full parts are made, so the last one is not rebuilt for every chapter.
- The files are Family Hub's own, in `stack/bookhub/chapter-files`. The book library is not changed.
- On the same page, **My rating of the whole series** and the family and personal tags for the series
  work as for a series of volumes (guide 10).

## Reading in Tachimanga on an iPad

Tachimanga reads from Komga through its Komga source.

1. In Tachimanga open **Browse → Extensions**, find **Komga** and install it.
2. Open the Komga source's settings (the cog beside it).
3. Fill in:
   - **Address**: `http://<the computer's address>:25600`, with no slash at
     the end. On the home network that is the computer's local address, for
     example `http://192.168.1.50:25600`.
   - **Username** and **Password**: the reader's Komga account.
4. Go back, open the Komga source and pick a series.

The iPad has to be able to reach the computer: on the same Wi-Fi, or through
Tailscale when away from home.

These steps follow Komga's guide for Mihon, the app Tachimanga is modelled
on. The names of the buttons in Tachimanga may differ a little. **This has
not yet been tried on a real iPad.**

## Reading in Readest, as one book

Press **Add to my books** on a series' page. Your reading app's catalogue (guide 9) then has the series
as **one book**: every chapter kept so far, in order, with a contents entry per chapter. The catalogue
offers the comic file above as a second download once it is made. Either is kept on the tablet, so it
reads offline. A long series comes as parts of 50 chapters, the same parts as the comic files. While the
series is ongoing, each new chapter makes the catalogue offer a longer copy of the last part, which
Readest downloads by itself if automatic download is on. The longer copy is a new book in Readest: open
it from the contents list at the chapter you were up to, and delete the shorter one.

**Finding a chapter in Readest.** The pages are pictures, so the first page of each chapter also carries
the chapter's name as text you cannot see. Search the book in Readest for "Chapter 21" and it goes to
the start of chapter 21. The contents list does the same.

## Reading in a browser

Open the series (its title or cover on the card) and pick a chapter.

- The chapter opens with every page under the last, which is how manhwa are
  drawn and works for manga on a tablet.
- Reaching the end, or pressing **Next**, marks the chapter read.
- Each kept chapter has a **File** button that downloads it as a CBZ file,
  for any comic reader app, and **Mark read** / **Mark unread** to set your
  place by hand.
- When every chapter is read, the card says **All caught up**.

## What is not built yet

These were agreed and are waiting on one thing: confirmation that Tachimanga
connects to Komga on a real iPad.

| Agreed | State |
|---|---|
| An account for each person, made by Family Hub and shown once in their profile settings | Not built. For now there is one trial account |
| An **Only me** switch that hides a series from everyone else, admins included | Not built. Everything followed is visible to everyone with the shelf |
| Read marks for each person | Not built. Family Hub's browser reader uses the series server's single set of marks; Tachimanga uses the Komga account's |

The way Komga would do each of these has been proved on a throwaway copy:
separate accounts, a series hidden from one account and visible to another,
and read marks that differ per account.

## Things to know

- **Stopping does not delete.** **Stop following** ends the search for new
  chapters. Chapters already kept stay on the disk. **Delete series** (admins)
  is the one that removes them: see "The same series followed twice" above.
- **Tachimanga's own list is not copied.** Series you follow inside
  Tachimanga from a reading site are not brought here; follow them again in
  Family Hub.
- **Sites break.** A source that stops working shows under "No answer from"
  in a search. Updating it is done in the series server: **Browse →
  Extensions**.
- **"VerifyError: Bad type on operand stack".** Some add-ons (Webtoon was
  one) are built in a way that makes Java turn them away. `docker-compose.yml`
  sets `JAVA_TOOL_OPTIONS` on the series server to skip that check for
  add-ons. If you see this error, check that the line is still there and
  restart the series server.
- **Disk space.** A chapter is usually 5 to 30 MB. A long series can pass
  several GB.
- **Komga notices new chapters on its own**, a little while after they are
  downloaded.

## Where it is kept

| Folder | What | Copy it when moving? |
|---|---|---|
| `stack/series` | The chapters, as CBZ files in a folder per site and series | Yes |
| `stack/bookhub/chapter-files` | Each followed series joined into comic files | No: made again from the chapters |
| `stack/suwayomi` | The series server's settings, sources and followed series | Yes |
| `stack/komga-config` | Komga's accounts and read marks | Yes |

None of this is in Family Hub's backup file. The nightly copy to a second disk
([guide 6](06-your-data-and-backups.md)) takes all three.

## What has been tested

Tested on the test PC against Suwayomi v2.4.2366 and Komga 1.28.1:

- connecting to the series server with and without a password;
- searching a real site, following a series, a chapter arriving as a CBZ
  file, the browser reader, read marks and the File download;
- Komga finding the chapters in the series folder and a reader account
  seeing them.

The chapter list on Downloads and **Delete series** were tried against a
stand-in series server (the one the tests use), with the queue's layout read
from the real one. Deleting a real series has not been tried yet.

Not yet tested: Tachimanga on a real iPad, the sites you use in Tachimanga,
and a series with hundreds of chapters.
