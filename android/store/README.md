# The Google Play page

- `texts.json`: title (30 characters at most), short text (80), long text (4000), in German and English.
- Pictures: run the workflow `android` by hand with "pictures", download its artifact, then
  `node android/store/frame.js <folder with the screens> <out folder>`. That also makes the
  icon and the wide picture on top of the page.
- Default language German (de-DE), translation English (en-GB). Category: Maps & Navigation.
- Contact: hallo@bimradar.at, https://bimradar.at/ . Privacy: https://bimradar.at/privacy/
- Free, all countries; the tests start in Austria.

## Answers for "App content"

| Question | Answer |
|---|---|
| Ads | none |
| Sign-in needed | no, everything is open |
| Target age | 13 and older (younger brings in the rules for children's apps) |
| Content rating | category "utility"; no to every question (no violence, no contact between users, no purchases, no location shown to others) |
| Government app, financial features, health, news | no to each |
| Advertising ID | not used |

## Answers for "Data safety"

What the website does counts, because the app shows our own site. Has to match `privacy/index.html`.

Data is collected: yes. All of it encrypted on the way: yes. People can ask for deletion: yes (by email). No accounts.

| Data | Collected | Shared | Needed or optional | What for |
|---|---|---|---|---|
| Precise location | yes: a trip from "my location" sends the coordinates to our server (not stored) and the walking route service (which logs) | yes, with the walking route service | optional | app functionality |
| Search history in the app | yes: what is typed into the place search goes to the search service | yes, with the search service | optional | app functionality |
| App interactions | yes: the access log knows which stop was opened, 14 days | no | needed | app functionality, analytics (daily counts), security |
| Device or other IDs | yes: the IP address in the access log, 14 days; for a reminder the address for notifications, six hours at most | yes: the map service sees the IP address | needed | app functionality, security |

Nothing else (no name, email, contacts, photos, files, messages, payments, health, crash reports).
Google lets data that a person sends off on purpose count as "not shared"; the table is the careful answer.
