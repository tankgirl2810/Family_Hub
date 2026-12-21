# 5. Finding and downloading new books

On the Discover page you look a book up, press **Ask for it**, and Family
Hub finds a copy, sends it to your torrent client and adds the finished file
to the library. It works the way asking for a film does.

## Asking for a book

1. **Discover → Find a book.** Type a title or an author. The answers come
   from a book catalogue (Hardcover when its key is saved, Open Library
   otherwise) as covers, each with its author, year, readers' rating and a
   few lines about it. A book the library already has says **In the
   library**.
2. Press **Ask for it.** Family Hub asks the download sites for that book
   and sends the best copy being shared: an EPUB before other formats, the
   name closest to the book, the most people sharing. The card then says
   **A copy is downloading**.
3. If nobody is sharing it, the request stays under **Requests** and Family
   Hub looks again once a day for two weeks. **Look again** starts that
   afresh, and **Cancel** takes the request away.
4. **Requests** shows everything the family has asked for and where it
   stands: being looked for, downloading, in the library, or not found.

**Pick a copy yourself** under a book, or **Search the download sites**
under the results, shows every copy being shared so you can choose one, as
this page used to. Use it for a particular edition or format, or for a book
the catalogue does not know.

With a Hardcover key, **Popular with readers** shows what its readers are
reading most that the library does not have.

Only the words you type are sent to the catalogue. With **Look up tags for
new books** switched off under Connections there is no catalogue to ask, and
the search goes straight to the download sites.

> The catalogue search was tried against Hardcover and Open Library, and
> asking for a book against a stand-in for Prowlarr; asking has not yet been
> tried against real download sites.

## How it fits together

```
Discover search ─▶ Prowlarr ─▶ your torrent client ─▶ finished-downloads folder
                                                              │ Family Hub copies ebook files
                                                              ▼
                                   library  ◀─ Calibre-Web Automated ◀─ import folder
```

Family Hub talks to **Prowlarr** for searching, and Prowlarr hands the
download to whichever client it is connected to. That is why any torrent
client Prowlarr supports will work.

> Tested so far only against a stand-in for Prowlarr (see the README).
> What you download is your responsibility: add only indexers you are
> entitled to use, and check what is legal where you live.

## A. Start Prowlarr

Skip this if the home server already runs Prowlarr; use that one.

```bash
docker compose --profile search up -d
```

Open <http://localhost:9696> and create its sign-in when asked.

## B. Add indexers

In Prowlarr: **Indexers → Add Indexer**. Add the ones you use. Family Hub
searches the **Books** categories (7000 and 7020), so pick indexers that
carry ebooks.

## C. Connect your torrent client to Prowlarr

In Prowlarr: **Settings → Download Clients → +** and choose your client.

- **Using the bundled qBittorrent:** start it with
  `docker compose --profile search --profile torrent up -d`, set its
  password ([guide 15](15-what-you-need.md), step 5) and press **Connect
  everything** under **Admin → Hub → Films and TV**. That adds qBittorrent
  to Prowlarr for you. To do it by hand instead, use host `gluetun` (the
  VPN container qBittorrent runs inside), port `8080`.
- **Using your own client:** enter its address and sign-in as usual, then
  press **Test** and **Save**.

## D. Tell Family Hub where finished downloads land

Family Hub watches one folder for finished ebook files (EPUB, PDF, MOBI,
AZW3 and a few others) and copies them into the library manager's import
folder. It copies rather than moves, so seeding continues.

1. With your own client, set a **separate folder for unfinished
   downloads**. (With the bundled qBittorrent and its address saved under
   Connections, Family Hub asks it which files are still downloading, so
   this is not needed.) In qBittorrent: **Options → Downloads → Keep incomplete
   torrents in**, for example `/downloads/incomplete`, with the default save
   path `/downloads/complete`. Family Hub ignores folders named `incomplete`,
   `temp`, `tmp` or `downloading`, and files less than two minutes old.
2. In `.env` set `DOWNLOADS_PATH` to the folder the client saves into, as
   the server sees it. With the bundled qBittorrent, leave the default.

## E. Connect Family Hub to Prowlarr

1. In Prowlarr: **Settings → General → API Key**. Copy it.
2. In Family Hub, sign in as an admin and open **Admin → Hub → Connections → Book search (Prowlarr)**.
3. Enter the address and paste the key.
   Use `http://prowlarr:9696` when Prowlarr runs from this project's compose
   file; otherwise use its real address, for example
   `http://192.168.1.10:9696`.
4. Press **Test connection**. It tells you whether the address answered and
   whether the key was accepted. Then press **Save**. It takes effect
   straight away; nothing needs restarting.
5. Fill in **Download progress (qBittorrent)** the same way. The Downloads
   page, the progress card and pausing all need it. With the bundled client
   the address is `http://gluetun:8080`.
6. Check the **Server** card further down **Admin → Hub**: "Search
   (Prowlarr)" should say Connected, and "Book library" and
   "Finished-downloads folder" should say Found.

Saving writes the value into the `.env` file (`PROWLARR_URL`,
`PROWLARR_API_KEY`, `QBITTORRENT_URL` and so on), so typing it in either
place has the same result. Keys and passwords are never shown again; to
change one, type the new one over it. **Remove** next to a field clears the
saved value. They are not included in **Download book data** or the daily
backups.

## F. Use it

1. **Discover → Search for a book.** EPUB results are listed first, then by
   seeders. Books you already own show **In library**. Your last search stays: open a
   result and come back, and the results (and where you had scrolled to) are
   still there, without asking the sites again, for two hours in that tab.

   Sites match whole words exactly, so Discover asks for a few spellings at
   once: as typed, without accents and apostrophes ("Savior's Café" and
   "Saviors Cafe"), and for a long title without its first word or two.
   Webtoons and manhwa are rarely on these sites at all; follow them chapter
   by chapter instead (guide 13).
2. Press **Download** (**Get (PDF)** on a PDF result). The button changes to **Sent**, and a small card in
   the bottom-right corner follows the book until it is in the library.
   **Downloads** (its own section, or the tab in Books) shows every download
   with **Pause**, **Continue**, the order they download in and, for admins,
   **Delete**, which removes the download and its files (a book already in
   the library stays there; delete it from its page).
3. When the download finishes, Family Hub copies the file to the import folder
   (checked every minute) and the library manager adds it. It then appears
   in the Library for everyone. A file qBittorrent is still downloading is
   left alone, even when the torrent has stalled and the file looks full
   size, so a half-finished volume never reaches the library. A file the library
   already has, byte for byte, is not added again: it is noted in the import
   log (from the inbox it goes to the "needs attention" folder instead).

If series by chapter is switched on (guide 13), the search can ask the series
server's reading sites, such as Webtoon, instead. Above the search box, choose
where a search goes:

- **Books and novels** asks the torrent sites, as described above.
- **Manga and webcomic sites** asks the reading sites. What they find appears
  under **Series on reading sites**, and **Follow** keeps every chapter on the
  server.

A search asks one or the other, never both, so a manga search does not wait
on the torrent sites and a book search does not wait on the reading sites.
The choice is remembered on that device for your profile. The **Find it**
buttons on the page search for a book, and **Find on reading sites** searches
the reading sites, whichever is chosen.

Who can do this: admins and members. Restricted profiles cannot.

## PDFs

Two ways to turn a PDF into an EPUB:

- **On arrival:** in the library manager's own settings, let automatic
  conversion to EPUB include PDFs. This project leaves PDFs out on purpose,
  because a large scanned PDF can hold up every book behind it
  ([guide 8](08-adding-and-sorting-books.md), "Why PDFs and comics are not
  converted").
- **On demand in Family Hub:** build the image with the converter included,
  then use **Convert to EPUB** on a PDF book's page:

  ```bash
  docker compose build --build-arg INSTALL_CALIBRE=true bookhub
  docker compose up -d
  ```

  The converted copy is kept alongside Family Hub's data and offered as a
  second download; the original PDF is not changed.

Text-based PDFs convert reasonably. Scanned or heavily laid-out PDFs
usually come out badly; that is a limit of the format, not the setup.

## Following authors and tags

**Discover → Your watchlist.**

- **Author:** Family Hub searches your indexers for that author and lists
  results you do not already own under **New for you**. It suggests; you
  press **Find it** to download. (Automatic downloading is not built.)
- **Genre or tag:** lists unread books carrying that tag, from your library
  and from the community tag packs. This draws on tags you and others have
  added; it is not a feed of newly published books.

Suggestions are refreshed every 12 hours, or when you press **Check again**.

## Recommendations

**Discover → Similar to books you've read**, and **Similar books** on any
book's page. Matches are scored by shared tags (family and personal tags
count most, then community tags, then book file tags) plus the same author. The
more you tag, the better they get.
