# Kindle to Notion Sync

A Node.js tool that automatically syncs your Kindle highlights to a Notion database.

## Features

- Scrapes highlights from your Amazon Kindle Notebook
- Creates book pages in Notion with metadata (title, author, URL)
- Adds highlights as quote blocks with location links
- Avoids duplicate highlights on subsequent syncs
- Tracks highlight count for each book

## Prerequisites

- Node.js (v14 or higher)
- A Notion account with API access
- Amazon account with Kindle highlights

## Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Notion

1. Create a new Notion integration at https://www.notion.so/my-integrations
2. Copy the "Internal Integration Token" (this is your `NOTION_API_KEY`)
3. Create a new database in Notion with the following properties (or use a pre-existing Readwise Notion page):
   - **Title** (title)
   - **Author** (text)
   - **URL** (url)
   - **Category** (select)
   - **Highlights** (number)
4. Share the database with your integration:
   - Click the "..." menu on your database
   - Select "Connect to" and choose your integration
5. Copy the database ID from the URL:
   - The database URL looks like: `https://www.notion.so/workspace/abc123def456...`
   - The database ID is the part after the last slash and before the `?` (if present)

### 3. Configure Environment Variables

1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```

2. Fill in your credentials in the `.env` file:
   ```
   AMAZON_EMAIL=your-email@example.com
   AMAZON_PASSWORD=your-amazon-password
   NOTION_API_KEY=secret_xxxxxxxxxxxx
   NOTION_DATABASE_ID=abc123def456...
   ```

## Usage

Run the sync:

```bash
npm start
```

Or:

```bash
npm run sync
```

The tool will:
1. Launch a browser and log into your Amazon Kindle Notebook
2. Scrape all books and their highlights
3. Create or update book pages in your Notion database
4. Add new highlights as quote blocks (skipping duplicates)

## How It Works

- **First Run**: Creates new pages for all books with highlights and adds all highlights
- **Subsequent Runs**: Only adds new highlights that don't already exist
- **Highlight Format**: Highlights are added as quote blocks with clickable location links that open in the Kindle app

## Troubleshooting

### "Missing NOTION_API_KEY or NOTION_DATABASE_ID"
Make sure your `.env` file exists and contains both required Notion credentials.

### "No data sources found in database"
Ensure you've shared your Notion database with the integration you created.

### Login Issues
If the Amazon login fails, the browser will open in non-headless mode so you can see what's happening. You may need to complete CAPTCHA or two-factor authentication manually.

### Rate Limits
If you have many books with many highlights, the sync might take a while. The tool processes books sequentially to avoid overwhelming the APIs.

## Notes

- The browser opens in visible mode during scraping so you can monitor the process
- Highlights include location numbers that link back to the Kindle app
- The tool uses Notion's data source API for better integration with Notion databases

## License

MIT