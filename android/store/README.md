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
| Sign-in needed | no, everything is open ("Friends" is joined with a name, without a password) |
| Target age | 13 and older (younger brings in the rules for children's apps) |
| Content rating | category "utility"; no violence, no purchases (coins are only earned by riding), no location shown to others. Users can interact: yes, friends see each other's chosen name, avatar and album; no messages, and either side can end it |
| Government app, financial features, health, news | no to each |
| Advertising ID | not used |

## Answers for "Data safety"

What the website does counts, because the app shows our own site. Has to match `privacy/index.html`.

Data is collected: yes. All of it encrypted on the way: yes. People can ask for deletion: yes (the "Friends" profile in the app itself, the rest by email). No accounts with a login.

| Data | Collected | Shared | Needed or optional | What for |
|---|---|---|---|---|
| Precise location | yes: a trip from "my location" sends the coordinates to our server (not stored) and the walking route service (which logs) | yes, with the walking route service | optional | app functionality |
| Search history in the app | yes: what is typed into the place search goes to the search service | yes, with the search service | optional | app functionality |
| App interactions | yes: the access log knows which stop was opened, 14 days | no | needed | app functionality, analytics (daily counts), security |
| Device or other IDs | yes: the IP address in the access log, 14 days; for a reminder the address for notifications, six hours at most | yes: the map service sees the IP address | needed | app functionality, security |
| Name | yes: the name chosen in "Friends", only for who joins; until deleted or 400 days unused | no (friends see it, which is what joining is for) | optional | app functionality |
| User IDs | yes: the code and the key of the "Friends" profile (the key only as a hash) | no | optional | app functionality |
| Other user-generated content | yes: avatar, caught lines with the number of rides, who is friends with whom, day of the last visit | no | optional | app functionality |

The location used for catching lines stays on the phone.
Nothing else (no email, contacts, photos, files, messages, payments, health, crash reports).
Google lets data that a person sends off on purpose count as "not shared"; the table is the careful answer.
