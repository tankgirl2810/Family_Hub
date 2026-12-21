# 12. What to read next

Family Hub works out each person's taste from the books they have **finished**
and the books they have **rated**, and uses it in two places.

Nothing happens until a person has finished or rated **five books**. Before
that there is too little to go on, and both places say how many more are
needed.

## Your taste, on the Dashboard

**Dashboard → My reading → Your taste** shows the picture Family Hub has of
you, so the suggestions are not a mystery. It is made from what you have
finished or rated, and from the series you follow by chapter and have read a
good deal of. A book you have open but have not finished does not count.
With both books and graphic novels behind you, **Everything | Books |
Graphic novels** shows your taste in each on its own.

- **How you rate:** your stars as five piles of books, and your average.
- **What you rate best:** the tags that mark the books you enjoyed, with the
  stars you gave them. A dot says where each tag comes from.
- **Read, but rated lower:** tags on at least two books you rated, half a
  star or more under your own average.
- **Series:** for graphic novels, the series you rate best.
- **Authors:** the ones you rate best. **Make a favourite** counts an author
  as strongly as two five-star books and asks about them first.

With no stars given yet, **What you read most** stands in for **What you
rate best**.

Under it, **More like what you like** has the first few books from both
lists below. Only you see any of this.

## In the library you already have

**Discover → In the library: similar to what I've read** shows the twelve
unread books in the library that match best, closest first. Each card says why:

- **More by** an author you rated well;
- the tags the book shares with books you enjoyed.

How it weighs things:

- A book you rated 4 or 5 counts for its author and tags. A book you rated
  1 or 2 counts against them. A book you finished without rating counts a
  little in favour.
- A tag on a handful of books says more than a tag on half the library, so
  "Gothic" outweighs "Fiction".
- Every sort of tag is used: book file, community, family and your own.

Books you have started, finished or rated are left out.

This view is only as good as the tags. A library where few books have tags
gives a short list; see [guide 10](10-tags.md).

## Books the library does not have

**Discover → Suggested for you this week** lists up to twelve books that are
not in the library:

- more books by the authors you rate highest, and
- well-liked books from the last 35 years on the subjects you rate highest.

A book is left out when the library has it or you have read it under any of
the names the catalogue knows it by, so the Spanish title of a book on the
server is not offered as a new one. In the list from the library itself, a
copy in a language you have not read is left out too.

Each has a reason, **Find it** (fills in the book search; only for people
who may find new books) and **Not for me** (the book is never suggested to
you again).

A new list is made once a week. **Suggest again** makes one now.

Things to know:

- The list comes from Open Library. What is sent is an author's name or a
  subject, never who is asking.
- With a Hardcover key (**Admin → Hub → Connections → Hardcover API key**),
  the subject half of the list comes from Hardcover instead: the most read
  books its readers file under that genre, mood or tag. A book is kept when
  the word is among the first few it is filed under, it was first published
  in the last 35 years, at least 20 Hardcover readers have it and they did
  not rate it badly. A series is offered once, by its earliest volume found,
  and an author twice at most. Without a key, or when Hardcover has
  nothing, Open Library is asked as before.
- It is switched off together with tag lookups: **Admin → Hub → Connections → Community tags from book catalogues → Look up tags for new
  books**.
- Your list is yours. Nobody else sees it, admins included.
- Subjects are matched by name, so the occasional suggestion is wide of the
  mark: a liking for the family tag "Pining" can bring up a book about pine
  trees. Use **Not for me**.
- Family tags that mean something only at home ("Read together") match
  nothing outside and are skipped.

## Manga and manhwa you might like

**Discover → Manga and manhwa you might like** comes from AniList (anilist.co), a free catalogue of manga,
manhwa and manhua whose readers tag every title and say what else people who liked it enjoyed.

- It starts from the series you have enjoyed: ones you follow chapter by chapter that you rated (or have
  read a fifth of, at least three chapters), and graphic novel series in the library you rated or finished
  a volume of.
- For each, Family Hub asks AniList what readers recommend, leaves out what you already follow or have in
  the library and anything you said **Not for me** to, and puts the rest in order: how many readers
  recommend it, from how many of your series, how well its tags match what you like, and how well it is
  liked. No one series fills the list.
- **Find on reading sites** searches your series server for it, ready to **Follow**. **On AniList** opens
  its page there.
- Only series titles are sent to AniList, never who is asking, and only while looking things up outside
  is switched on (the same switch as Open Library). Answers are kept for a week; a few series are asked
  about at a time, because AniList allows only so many questions a minute. **Look again** asks about any
  left.

Series you follow chapter by chapter also count towards your taste for every suggestion, with the
reading site's tags: a rated series by its rating, an unrated one once you are a fifth of the way in.

## Authors you like, and ones you do not

**Discover → Authors for my suggestions.** Type an author (the library's authors are offered as you type)
and press **I like them** or **I don't like them**. **Not this author** on a weekly suggestion does the
same as "I don't like them".

- An author you like counts as strongly as two books you rated five stars: their unread books come first,
  and they are the first authors asked about when looking for books the library lacks. Each one also
  counts towards the handful of books needed before suggestions start.
- An author you do not like is never suggested, in the library or from outside.
- The cross on a name takes it off the list; adding it to the other list moves it across.

Only you see your lists. They are kept in Family Hub's own data, so they move to the home server with it.

## The other suggestions on the Discover page


| Section | What it shows |
|---|---|
| Similar to books you've read | Pick one book you finished; see books that share its tags or author, in the library or not |
| New for you | Books for the authors and tags you follow under **Your watchlist** on the same page ([guide 5](05-finding-new-books.md), "Following authors and tags") |
