# secret-santa
A little web app for Secret Santa drawings. Check it out live here https://secret-santa-vs33.onrender.com/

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

Pick one way to send. With neither configured, emails are printed to the server console.

- **Brevo** (free, 300 emails/day): set `BREVO_API_KEY` and `MAIL_FROM`. It sends over HTTPS, so it works on hosts that block SMTP, including Render's free plan. `MAIL_FROM` must be a sender you've verified in Brevo.
- **SMTP**, such as Gmail with an app password: set the `SMTP_*` variables and `MAIL_FROM`. This works locally but not on Render's free plan.

If both are set, Brevo is used. If some emails fail during a draw, the organizer dashboard shows a **Retry failed emails** button.

### Data

With `DATABASE_URL` set (for example a free Neon Postgres database), groups are stored in a `groups` table that the app creates on startup. Without it, groups are kept in `data/db.json`, which is fine locally but is wiped when a host redeploys.

## Deploying to Render for free

1. Push the repo to GitHub.
2. In Render, choose **New → Blueprint** and pick the repo. Render reads [render.yaml](render.yaml).
3. Fill in the three secrets it asks for: `DATABASE_URL`, `BREVO_API_KEY` and `MAIL_FROM`.

Free Render services go to sleep after 15 minutes without visitors, so the first page load after that takes up to a minute.
