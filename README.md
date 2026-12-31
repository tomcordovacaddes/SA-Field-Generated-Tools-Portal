# SA Field Generated Tools Portal

The SA Field Generated Tools Portal is a local web app for browsing, uploading, reviewing, and giving feedback on field-generated tools. It is a single-page interface served by a Node.js backend, with MongoDB as the store for tools, review items, feedback, and tags.

Open the app at `http://127.0.0.1:3000/` after the server is running. The first screen is a sign-in page. Create a profile with a name, email, and password, then sign in. The header shows that profile. Profiles are stored in the `users` collection, and passwords are hashed. A new profile is marked `unverified`, stores a 6-digit verification code, and starts with `permissions: ["user"]`. The User / Admin toggle appears only when `permissions` includes `admin`. Other signed-in users stay on the User view. After a correct email and password, an unverified profile must enter that code. A matching code marks the profile `verified` and opens the portal. A wrong code shows an error and keeps the portal closed. A profile that is already verified skips that screen. Catalog changes require a verified session.

## What it does

The page has two modes:

- **User mode** shows Chat Search, featured and hackathon tool carousels, plus tool details, downloads, and feedback.
- **Admin mode** shows the library overview, usage chart, review queue, feedback queue, and the full uploaded-tools table.

From the page you can:

- Filter and sort the uploaded tools, and page through the inventory.
- Upload a tool, including an optional GitHub repository link and instruction file.
- Review a submission and publish it into the tool catalog when its required information is present.
- Leave feedback and a star rating on a tool.
- Delete selected tools from the catalog.
- Download a detailed Excel report of the current library view.

Uploads, published reviews, deletions, and feedback are saved to MongoDB when the server is connected. Gmail messages and file downloads are simulated in the page. They are not sent or stored as files.

The Admin Overview cards, Library Health checks, Usage Over Time chart, and Recent Activity list are calculated from the loaded catalog and feedback. If MongoDB is not configured or the connection fails, the page shows its built-in sample catalog and a banner that says what happened. Those sample records are not written to the database unless you load them with the sample-data command.

## Project files

- `SA Field Generated Tools Portal.html` is the page.
- `public/portal.js` is the page script.
- `public/index.html` is a shortcut the server uses to serve the page.
- `server.js` is the Node.js server.
- `sample-data/` holds JSON documents exported from the original demo catalog.
- `load-sample-data.js` loads those documents into MongoDB.

## Configure and run the server

You need Node.js and a MongoDB deployment. The deployment can be a local MongoDB server or a MongoDB Atlas cluster.

1. Open a terminal and go to the project folder, then install the dependencies:

```bash
cd path-to-SA-Field-Generated-Tools-Portal
npm install
```

2. Create a `.env` file in this folder. You can start from `.env.example`:

```bash
MONGODB_URI=mongodb+srv://USER:PASSWORD@CLUSTER.mongodb.net/?retryWrites=true&w=majority
MONGODB_DB=sa_field_tools
PORT=3000
SESSION_SECRET=replace-with-a-long-random-string
VOYAGE_API_KEY=
VOYAGE_EMBEDDINGS_URL=https://ai.mongodb.com/v1/embeddings
VOYAGE_MODEL=voyage-4-lite
VOYAGE_DIMENSIONS=512
```

`MONGODB_URI` is the connection string. `MONGODB_DB` is the database name. If `MONGODB_DB` is empty, the server uses `sa_field_tools`. `PORT` is optional and defaults to `3000`.

The server reads `.env` on startup. A connection string set only in the shell is replaced by the value in `.env` when that file exists. To point one run at a different file, set `PORTAL_ENV_FILE` to that file's path before starting the server.

3. Start the server:

```bash
npm start
```

4. Open `http://127.0.0.1:3000/`.

The status line under the upload controls says which database is connected. If `MONGODB_URI` is missing, the banner says **No Database Specified**. If the string is set but MongoDB cannot be reached, the banner says **Database Connection Failed**. In both cases the page still opens and shows sample data.

To load the original demo catalog into the configured database:

```bash
npm run load-sample
```

That command upserts the documents in `sample-data/` into the `tools`, `reviews`, `featured`, `usage`, `settings`, and `tags` collections. The page reads `tools`, `reviews`, and `feedback` when it loads the catalog.

The `tags` collection tracks each tag separately from the tools that use it. A tag document has `event` for an event association, `private` for a private tag, and `ownerId` for the owner of a private tag. Public catalog tags leave `ownerId` empty. Each tag also stores `path`, a lowercase version of the label with the hash mark and other punctuation removed. A public event tag opens at the portal address plus that path, for example `http://127.0.0.1:3000/hackathon2026`. That page does not require a sign-in. It lists only current tools with that tag, and anyone can open Tool Details. Feedback on that page is available after a verified sign-in. A private tag, a tag that is not an event, and an unknown path show the same unavailable message. `sample-data/private-tag.example.json` is a private tag you can review. The sample loader does not insert it.

When a tool is submitted, each new tag is added to `tags` as public and not an event. Its `path` is saved from the sanitized label. If the new label contains "hackathon", the page asks whether it is associated with a Hackathon. Yes marks that tag `event: true`. No keeps `event: false`. A tag that already exists is left unchanged.

## Chat Search

Chat Search sits at the top of the User page. A signed-in user describes a scenario. The server embeds that text with Voyage AI, runs Atlas Vector Search on the `tools` collection, and returns the closest current tools with a relevance score. Each tool stores a `fullDescription` made from its title, description, creators, and purpose. That field is the text that gets embedded. The reply is a stock sentence for now. The model call is stubbed in `composeChatResponse` in `server.js`.

Chat Search needs an Atlas cluster in `MONGODB_URI`, an Atlas-managed embedding key, and a vector index. A local MongoDB server cannot run the vector query. The key calls `https://ai.mongodb.com/v1/embeddings`. A key issued directly by Voyage AI needs `VOYAGE_EMBEDDINGS_URL` set to `https://api.voyageai.com/v1/embeddings`.

After the catalog is loaded, embed the current tools and create the index:

```bash
npm run embed-tools
```

Run that again after catalog changes. A newly uploaded tool is not included until the command runs again. Restart the server after adding `VOYAGE_API_KEY` so search can embed the user's text.
