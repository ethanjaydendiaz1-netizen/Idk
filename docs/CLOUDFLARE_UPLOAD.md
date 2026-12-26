# Put the site online by drag and drop

For the owner. You need a Cloudflare account and the upload folder (or zip). There is nothing to install and no command to type.

The folder holds 16 files, each under Cloudflare's 25 MiB limit. It is a finished site: do not add files to it, and do not put this repository in the uploader instead.

## 1. Make a database

1. Sign in at <https://dash.cloudflare.com>.
2. Open **Storage & databases**, then **D1 SQL database**.
3. Choose **Create Database**, type the name `ucrn`, and create it. Leave it empty. The site makes its own tables.

## 2. Upload the site

1. Open **Workers & Pages** and choose **Create application**.
2. Choose **Get started** under Pages, then **Drag and drop your files**. If you are shown a page for Workers, look for the link to Pages; the Workers uploader is a different one.
3. Type a project name. It becomes the address, for example `my-chess.pages.dev`.
4. Drag in the folder or the zip, and choose **Deploy site**.

The address now shows a page headed "The site is up. Now connect its database".

## 3. Connect the database and choose your password

In your project, open **Settings**.

1. Under **Bindings**, add a **D1 database**. Variable name: `DB`, in capitals. Database: `ucrn`.
2. Under **Variables and Secrets**, add these. Choose **Encrypt** for the first two.

| Name | Value |
|---|---|
| `ADMIN_SECRET` | Your password for running the site: 24 or more random characters. Keep a copy, because Cloudflare will not show it again |
| `SESSION_KEY` | A different 24 or more random characters. You never have to type it again |
| `SOURCE_URL` | An `https` link to this site's source code. The AGPL licence requires offering it to visitors, so add it before you tell people about the site |
| `CONTACT` | Optional: an email address or `https` link, shown on the Help page |

## 4. Upload once more

Settings only count from the next deployment. Open **Deployments**, choose **Create a new deployment**, and drag in the same folder again. If you are asked, choose **Production**.

Open the address. The site is there, with an empty database.

## 5. Turn on the engines

1. On the site, open **Settings** and sign in with `ADMIN_SECRET`.
2. Open **Engines** and choose **Add shipped Stockfish 19 (Lite, single thread)**, then **Test and approve** on its build.
3. Do the same for the other shipped engines you want.

## 6. Your own domain

In the project, open **Custom domains**, choose **Set up a domain** and follow the steps.

## Later versions

Upload the new folder under **Create a new deployment**, as in step 4. If the new version needs changes to the database, the site makes them on its first request. Export the database first if you want a copy to go back to.

## Good to know

- **The free plan allows 100,000 server requests a day.** Pages, piece pictures and puzzles are handed out by the server here, so they count. The large engine files do not. Opening the front page took 23 requests the first time and 6 the next (counted in the local runtime), because browsers keep pictures for a day.
- **Online games use the most.** Each player's page asks for news every 1.5 seconds, so a ten-minute game between two people is about 800 requests. By that sum the free plan covers roughly 120 such games a day and little else. Games against the computer run in the visitor's browser and ask for almost nothing. A site with regular online play needs Cloudflare's paid plan.
- **There is no timer.** Cloudflare Pages has none, so the minute's work (games nobody finished, overdue jobs) is done when someone uses the site. Nothing is lost while nobody does.
- A project made by drag and drop cannot be switched to deploying from Git later. You would make a new project and connect the same database.

## For developers

`npm run build:upload` makes `dist/ucrn-upload/` and refuses to finish if there are more than 20 files, one is over 25 MiB, or a file is one the uploader rejects. The small files are joined into `packs/*.bin`; `src/api/upload.ts` hands each one out at its usual address with its usual headers. Every address, hash and API call is the same as in the ordinary build. The migrations are inside the server, and each is recorded in the same `d1_migrations` table that Wrangler uses.

`tests/upload.test.ts` checks this. Any browser test runs against the upload folder with `UCRN_UPLOAD=1` in front, except `e2e-proposals.mjs`, which triggers the timer by hand.

If tables were made by pasting SQL by hand, the site goes by `schema_meta.version` and runs only the later migrations.
