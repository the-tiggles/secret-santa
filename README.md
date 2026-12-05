# secret-santa
A little web app for Secret Santa drawings.

## How it works

1. **Create a group** on the homepage. You get a 6-character group ID to share, plus a private **organizer link**. The organizer link is saved in your browser, but keep a copy anyway.
2. **People join** by entering the group ID (or opening the invite link). Each person adds their name, email and a list of gift ideas. They can come back later in the same browser to edit their entry or leave.
3. **The organizer starts the draw** from the organizer link. Everyone is emailed the name of the person they're buying for, with that person's gift ideas. Nobody draws themselves. The organizer doesn't see the matches, so they can take part too. Once names are drawn, the group is locked.

## Running it

Requires Node.js 22+.

```bash
npm install
cp .env.example .env   # then fill in your SMTP details
npm start              # http://localhost:3000
```

`npm run dev` restarts the server when files change. `npm test` runs the tests.

### Email

Emails are sent over SMTP using the `SMTP_*` and `MAIL_FROM` settings in `.env`. Any SMTP provider works, for example Gmail with an app password, SendGrid, Mailgun or Postmark.

If `SMTP_HOST` is not set, the app runs in dev mode: emails are printed to the server console and not sent. If some emails fail during a draw, the organizer dashboard shows a **Retry failed emails** button.

### Data

Groups are stored in `data/db.json`. You can change the location with `DATA_FILE`. This store suits a single server process. Back the file up if the group matters to you.
